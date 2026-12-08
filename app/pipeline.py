"""
Sequence analysis pipeline, refactored from computational_biology_lessons.ipynb.

Same steps as the notebook (QC -> BLAST -> annotation -> ORFs -> recommendation),
but every function returns plain dicts so FastAPI can serialise them.
"""
from __future__ import annotations

import io
import os
import re
import time
import urllib.parse
import urllib.request
from collections import Counter
from typing import Any, Callable, Dict, List, Optional

from Bio import Entrez, SeqIO
from Bio.Blast import NCBIWWW, NCBIXML
from Bio.Seq import Seq
from Bio.SeqUtils import gc_fraction, molecular_weight

# NCBI requires a contact email for Entrez. Set NCBI_EMAIL in Render's env vars.
Entrez.email = os.getenv("NCBI_EMAIL", "")
Entrez.tool = "bioseq-lab"

DNA_CHARS = set("ATGC")
RNA_CHARS = set("AUGC")
PROTEIN_CHARS = set("ACDEFGHIKLMNPQRSTVWY")
AMBIGUOUS_NUC = set("NRYSWKMBDHV")
AMBIGUOUS_PROTEIN = set("XBZJ")

MAX_QC_LENGTH = 50_000
MAX_BLAST_LENGTH = 5_000


# --------------------------------------------------------------------------
# Input cleaning
# --------------------------------------------------------------------------
def clean_sequence(raw: str) -> str:
    """Drop FASTA headers, whitespace, digits and stray symbols; upper-case."""
    lines = [ln for ln in raw.splitlines() if not ln.lstrip().startswith(">")]
    return re.sub(r"[^A-Za-z]", "", "".join(lines)).upper()


# --------------------------------------------------------------------------
# Quality control
# --------------------------------------------------------------------------
def detect_sequence_type(sequence: str) -> str:
    """DNA / RNA / Protein / Unknown.

    The notebook version classed any DNA containing N (or R, Y, K, ...) as
    Protein, because those letters are also amino acids. Here a sequence is
    nucleotide if >= 90% of it is A/C/G/T/U/N and every letter is IUPAC.
    """
    if not sequence:
        return "Unknown"
    seq_set = set(sequence)
    nuc_like = sum(1 for c in sequence if c in "ACGTUN") / len(sequence)
    if nuc_like >= 0.9 and seq_set <= (set("ACGTU") | AMBIGUOUS_NUC):
        return "RNA" if ("U" in seq_set and "T" not in seq_set) else "DNA"
    if seq_set <= (PROTEIN_CHARS | AMBIGUOUS_PROTEIN):
        return "Protein"
    return "Unknown"


def validate_sequence(sequence: str, seq_type: Optional[str] = None) -> Dict[str, Any]:
    issues: List[str] = []
    detected = detect_sequence_type(sequence)
    if seq_type is None:
        seq_type = detected
    elif seq_type != detected:
        issues.append(f"Type mismatch: specified {seq_type} but detected {detected}")

    length = len(sequence)
    if length < 10:
        issues.append(f"Sequence very short ({length} bp/aa)")
    if length > 50_000:
        issues.append(f"Sequence very long ({length} bp/aa) - may take time to process")

    seq_set = set(sequence)
    ambiguous_count = 0
    if seq_type == "DNA":
        valid = DNA_CHARS | AMBIGUOUS_NUC
        ambiguous_count = sum(1 for c in sequence if c in AMBIGUOUS_NUC)
    elif seq_type == "RNA":
        valid = RNA_CHARS | AMBIGUOUS_NUC
        ambiguous_count = sum(1 for c in sequence if c in AMBIGUOUS_NUC)
    elif seq_type == "Protein":
        valid = PROTEIN_CHARS | AMBIGUOUS_PROTEIN
        ambiguous_count = sum(1 for c in sequence if c in AMBIGUOUS_PROTEIN)
    else:
        issues.append(f"Unknown sequence type: {detected}")
        valid = set()

    invalid = seq_set - valid
    if invalid:
        issues.append(f"Invalid characters found: {sorted(invalid)}")

    if ambiguous_count and length:
        pct = ambiguous_count / length * 100
        if pct > 10:
            issues.append(f"High ambiguous content: {pct:.1f}%")

    gc_content = None
    if seq_type in ("DNA", "RNA") and length:
        try:
            gc_content = gc_fraction(sequence) * 100
            if gc_content < 20 or gc_content > 80:
                issues.append(f"Unusual GC content: {gc_content:.1f}%")
        except Exception:
            issues.append("Could not calculate GC content")

    # Biopython wants exactly "DNA", "RNA" or "protein" (the notebook passed
    # lower-case "dna", which always raised and left the weight at 0).
    mol_weight = 0.0
    bio_type = {"DNA": "DNA", "RNA": "RNA", "Protein": "protein"}.get(seq_type)
    if bio_type and not invalid:
        try:
            mol_weight = float(molecular_weight(sequence, seq_type=bio_type))
        except Exception:
            issues.append("Could not calculate molecular weight (ambiguous residues)")

    if seq_type in ("DNA", "RNA"):
        for base in "ATGCU":
            if base * 10 in sequence:
                issues.append(f"Long homopolymer repeat of {base} detected")
                break

    return {
        "is_valid": not invalid and length >= 10,
        "seq_type": seq_type,
        "length": length,
        "gc_content": gc_content,
        "molecular_weight": mol_weight,
        "ambiguous_count": ambiguous_count,
        "issues": issues,
        "composition": dict(sorted(Counter(sequence).items())),
    }


# --------------------------------------------------------------------------
# ORF finder (6 frames)
# --------------------------------------------------------------------------
def find_orfs(sequence: str, min_length: int = 100, limit: int = 30) -> Dict[str, Any]:
    seq = Seq(sequence.upper().replace("U", "T"))
    L = len(seq)
    stops = {"TAA", "TAG", "TGA"}
    orfs: List[Dict[str, Any]] = []

    for strand, nuc in ((1, seq), (-1, seq.reverse_complement())):
        s = str(nuc)
        for frame in range(3):
            i = frame
            while i < len(s) - 2:
                if s[i : i + 3] != "ATG":
                    i += 3
                    continue
                j = i + 3
                while j < len(s) - 2 and s[j : j + 3] not in stops:
                    j += 3
                if j >= len(s) - 2:  # no stop codon: incomplete ORF
                    break
                length = j - i + 3
                if length >= min_length:
                    protein = str(nuc[i : j + 3].translate(to_stop=True))
                    orfs.append(
                        {
                            "start": i + 1 if strand == 1 else L - j - 2,
                            "end": j + 3 if strand == 1 else L - i,
                            "strand": strand,
                            "frame": frame + 1,
                            "length": length,
                            "protein_length": len(protein),
                            "protein": protein[:1500],
                            "protein_truncated": len(protein) > 1500,
                        }
                    )
                i = j + 3  # skip nested ATGs inside this ORF

    orfs.sort(key=lambda o: o["length"], reverse=True)
    return {"count": len(orfs), "orfs": orfs[:limit]}


# --------------------------------------------------------------------------
# Quick analysis (instant, no network)
# --------------------------------------------------------------------------
def quick_analysis(raw: str, seq_type: Optional[str] = None, min_orf: int = 100) -> Dict[str, Any]:
    seq = clean_sequence(raw)
    qc = validate_sequence(seq, seq_type)
    result: Dict[str, Any] = {"sequence_length": len(seq), "qc": qc, "orfs": [], "orf_count": 0}
    if qc["is_valid"] and qc["seq_type"] in ("DNA", "RNA"):
        found = find_orfs(seq, min_length=max(30, min_orf))
        result["orfs"], result["orf_count"] = found["orfs"], found["count"]
    result["recommendation"] = (
        "Fix QC issues and re-submit"
        if not qc["is_valid"]
        else "QC passed. Run the database search to check whether this sequence is already known."
    )
    return result


# --------------------------------------------------------------------------
# NCBI BLAST + annotation (slow: runs in a background job)
# --------------------------------------------------------------------------
BLAST_URL = "https://blast.ncbi.nlm.nih.gov/Blast.cgi"
UA = "bioseq-lab/1.0 (educational project)"


def _blast_request(params: Dict[str, Any], post: bool = False, timeout: int = 60) -> str:
    data = urllib.parse.urlencode(params)
    if post:
        req = urllib.request.Request(BLAST_URL, data=data.encode(), headers={"User-Agent": UA})
    else:
        req = urllib.request.Request(f"{BLAST_URL}?{data}", headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "replace")


def blast_search(
    sequence: str,
    seq_type: str,
    max_hits: int = 10,
    e_value: float = 0.001,
    progress: Optional[Callable[..., None]] = None,
    max_wait: int = 900,
    fast: bool = True,
) -> List[Dict[str, Any]]:
    """NCBI BLAST through the URL API, reporting progress (stage, RID) as it goes.

<<<<<<< HEAD
    Split into submit / poll / fetch so the web page can show what is happening.
    Very short queries first try relaxed "short sequence" settings; if NCBI rejects
    those, the search is retried automatically with the standard settings.
=======
    Same as Bio.Blast.NCBIWWW.qblast, but split into submit / poll / fetch so the web
    page can show what is happening. Nucleotide searches use megablast, which is much
    faster and is what you want for "does this exact sequence already exist?".
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
    """
    note = progress or (lambda **kw: None)
    if seq_type == "Protein":
        program, database = "blastp", ("swissprot" if fast else "nr")
    elif seq_type in ("DNA", "RNA"):
        program, database = "blastn", ("refseq_rna" if fast else "nt")
    else:
        raise ValueError(f"Unknown sequence type: {seq_type}")

<<<<<<< HEAD
    base: Dict[str, Any] = {
=======
    params: Dict[str, Any] = {
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
        "CMD": "Put", "PROGRAM": program, "DATABASE": database, "QUERY": sequence,
        "HITLIST_SIZE": max_hits, "EXPECT": e_value, "FORMAT_TYPE": "XML",
        "tool": "bioseq-lab", "email": os.getenv("NCBI_EMAIL", ""),
    }
    if program == "blastn":
<<<<<<< HEAD
        base["MEGABLAST"] = "on"
    relaxed: Dict[str, Any] = {}
    if program == "blastp" and len(sequence) < 30:
        relaxed = {"WORD_SIZE": 2, "MATRIX_NAME": "PAM30", "EXPECT": 20000, "FILTER": "F", "COMPOSITION_BASED_STATISTICS": 0}
    if program == "blastn" and len(sequence) < 50:
        relaxed = {"MEGABLAST": "off", "WORD_SIZE": 7, "EXPECT": 1000, "FILTER": "F"}

    def attempt(params: Dict[str, Any]) -> List[Dict[str, Any]]:
        note(stage=f"Submitting to NCBI ({program} vs {database})...")
        text = _blast_request(params, post=True)
        rid_m = re.search(r"RID\s*=\s*(\S+)", text)
        eta_m = re.search(r"RTOE\s*=\s*(\d+)", text)
        if not rid_m:
            msg = re.search(r"Message ID#\d+\s*Error:\s*([^<\n]+)", text)
            raise RuntimeError("NCBI rejected the search: " + (msg.group(1).strip() if msg else "no request ID came back."))
        rid = rid_m.group(1)
        eta = int(eta_m.group(1)) if eta_m else 30
        note(stage=f"Submitted. NCBI estimates about {eta}s.", rid=rid, eta=eta)

        start = time.time()
        unknown = 0
        time.sleep(min(eta, 20))  # NCBI asks clients to wait before the first poll
        while True:
            waited = int(time.time() - start)
            if waited > max_wait:
                raise TimeoutError(f"NCBI is still working after {max_wait // 60} minutes (RID {rid}). Try a shorter sequence.")
            info = _blast_request({"CMD": "Get", "FORMAT_OBJECT": "SearchInfo", "RID": rid})
            if "Status=FAILED" in info:
                raise RuntimeError(f"NCBI reported that the search failed (RID {rid}).")
            if "Status=UNKNOWN" in info:
                unknown += 1  # can be a brief hiccup right after submitting; give it a few polls
                if unknown >= 3:
                    raise RuntimeError(f"NCBI does not recognise this search (RID {rid}).")
            elif "Status=READY" in info:
                if "ThereAreHits=no" in info:
                    return []
                break
            else:
                unknown = 0
            note(stage=f"NCBI is searching... {waited}s elapsed", rid=rid, eta=eta)
            time.sleep(15 if unknown == 0 else 8)  # NCBI asks for >= 10 s between polls normally

        note(stage="Downloading results...", rid=rid)
        xml = _blast_request({"CMD": "Get", "FORMAT_TYPE": "XML", "RID": rid}, timeout=120)
        record = list(NCBIXML.parse(io.StringIO(xml)))[0]

        hits = []
        for aln in record.alignments[:max_hits]:
            hsp = aln.hsps[0]
            species = "Unknown"
            if "[" in aln.title and "]" in aln.title:
                species = aln.title.split("[")[1].split("]")[0]
            hits.append(
                {
                    "accession": aln.accession,
                    "definition": aln.title[:200],
                    "e_value": hsp.expect,
                    "bit_score": hsp.bits,
                    "identity": hsp.identities / hsp.align_length * 100,
                    "alignment_length": hsp.align_length,
                    "species": species,
                }
            )
        return hits

    if relaxed:
        try:
            return attempt({**base, **relaxed})
        except RuntimeError as exc:
            note(stage="NCBI did not accept the short-sequence settings. Retrying with standard settings...")
            return attempt(base)
    return attempt(base)
=======
        params["MEGABLAST"] = "on"
    # short queries need relaxed settings or NCBI returns nothing
    if program == "blastp" and len(sequence) < 30:
        params.update({"WORD_SIZE": 2, "MATRIX_NAME": "PAM30", "EXPECT": 20000, "FILTER": "F"})
    if program == "blastn" and len(sequence) < 50:
        params.update({"MEGABLAST": "off", "WORD_SIZE": 7, "EXPECT": 1000, "FILTER": "F"})

    note(stage=f"Submitting to NCBI ({program} vs {database})...")
    text = _blast_request(params, post=True)
    rid_m = re.search(r"RID\s*=\s*(\S+)", text)
    eta_m = re.search(r"RTOE\s*=\s*(\d+)", text)
    if not rid_m:
        raise RuntimeError("NCBI did not accept the search (no request ID came back). Try again in a minute.")
    rid = rid_m.group(1)
    eta = int(eta_m.group(1)) if eta_m else 30
    note(stage=f"Submitted. NCBI estimates about {eta}s.", rid=rid, eta=eta)

    start = time.time()
    time.sleep(min(eta, 20))  # NCBI asks clients to wait before the first poll
    while True:
        waited = int(time.time() - start)
        if waited > max_wait:
            raise TimeoutError(f"NCBI is still working after {max_wait // 60} minutes (RID {rid}). Try a shorter sequence.")
        info = _blast_request({"CMD": "Get", "FORMAT_OBJECT": "SearchInfo", "RID": rid})
        if "Status=FAILED" in info:
            raise RuntimeError(f"NCBI reported that the search failed (RID {rid}).")
        if "Status=UNKNOWN" in info:
            raise RuntimeError("NCBI no longer knows this search (it expired). Please run it again.")
        if "Status=READY" in info:
            if "ThereAreHits=no" in info:
                return []
            break
        note(stage=f"NCBI is searching... {waited}s elapsed", rid=rid, eta=eta)
        time.sleep(15)  # NCBI asks for >= 10 s between polls

    note(stage="Downloading results...", rid=rid)
    xml = _blast_request({"CMD": "Get", "FORMAT_TYPE": "XML", "RID": rid}, timeout=120)
    record = list(NCBIXML.parse(io.StringIO(xml)))[0]

    hits = []
    for aln in record.alignments[:max_hits]:
        hsp = aln.hsps[0]
        species = "Unknown"
        if "[" in aln.title and "]" in aln.title:
            species = aln.title.split("[")[1].split("]")[0]
        hits.append(
            {
                "accession": aln.accession,
                "definition": aln.title[:200],
                "e_value": hsp.expect,
                "bit_score": hsp.bits,
                "identity": hsp.identities / hsp.align_length * 100,
                "alignment_length": hsp.align_length,
                "species": species,
            }
        )
    return hits
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af


def fetch_annotation(accession: str, seq_type: str) -> Optional[Dict[str, Any]]:
    try:
        db = "protein" if seq_type == "Protein" else "nucleotide"
        handle = Entrez.efetch(db=db, id=accession, rettype="gb", retmode="text")
        record = SeqIO.read(handle, "genbank")
        handle.close()

        features = []
        for f in record.features[:10]:
            q = {k: (v[0] if len(v) == 1 else v) for k, v in f.qualifiers.items()}
            features.append({"type": f.type, "location": str(f.location), "qualifiers": q})

        refs = [
            {"title": r.title, "authors": r.authors, "journal": r.journal}
            for r in record.annotations.get("references", [])[:3]
        ]
        return {
            "accession": record.id,
            "description": record.description,
            "organism": record.annotations.get("organism", "Unknown"),
            "sequence_length": len(record.seq),
            "features": features,
            "references": refs,
        }
    except Exception:
        return None


def database_search(
    sequence: str, seq_type: str, fast: bool = True, progress: Optional[Callable[..., None]] = None
) -> Dict[str, Any]:
    """BLAST + novelty call + annotation. Same thresholds as the notebook."""
    hits = blast_search(sequence, seq_type, max_hits=10, progress=progress, fast=fast)
    is_novel, annotation = True, None

    if hits:
        best = hits[0]
        if best["identity"] >= 99.0 and best["e_value"] < 1e-50:
            is_novel = False
            annotation = fetch_annotation(best["accession"], seq_type)

    if progress:
        progress(stage="Reading annotation..." if not is_novel else "Finishing up...")
    if not is_novel:
        rec = (
            "Sequence FOUND in database. Review annotations, species information, "
            "and functional characterization from existing literature."
        )
    elif seq_type in ("DNA", "RNA"):
        rec = (
            "NEW SEQUENCE DETECTED. Proceed with ORF analysis to identify potential coding "
            "regions, then perform protein BLAST on translated sequences."
        )
    else:
        rec = (
            "NEW SEQUENCE DETECTED. Proceed with Multiple Sequence Alignment (MSA) to identify "
            "conserved domains and functional motifs."
        )

    return {"is_novel": is_novel, "blast_hits": hits, "best_annotation": annotation, "recommendation": rec}
