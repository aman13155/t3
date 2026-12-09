"""
DNA sequence calculator for BioSeq Lab.

Everything here is computed locally with Biopython (no network). Input may be DNA or
RNA (U is converted to T) and an optional 1-based region [start, end].
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from Bio.Restriction import Analysis, RestrictionBatch
from Bio.Seq import Seq
from Bio.SeqUtils import MeltingTemp as mt
from Bio.SeqUtils import molecular_weight

from . import dna_extras

IUPAC_DNA = set("ACGTNRYSWKMBDHV")
MAX_LEN = 50_000
MAX_OUT = 20_000  # longest sequence string returned per output; pick a region for more
ENZYMES = [
    "EcoRI", "BamHI", "HindIII", "XhoI", "NcoI", "NdeI", "SalI", "XbaI", "KpnI", "SacI",
    "NotI", "PstI", "SmaI", "SpeI", "ApaI", "BglII", "ClaI", "EcoRV", "NheI", "MluI",
]


def _cap(text: str) -> Dict[str, Any]:
    return {"seq": text[:MAX_OUT], "truncated": len(text) > MAX_OUT, "length": len(text)}


def _ratio(a: float, b: float) -> Optional[float]:
    return a / b if b else None


def _gc_profile(seq: str) -> Dict[str, Any]:
    n = len(seq)
    if n < 40:
        return {"window": n, "step": n, "values": []}
    window = max(20, min(200, n // 10))
    step = max(1, (n - window) // 150)
    vals = []
    for i in range(0, n - window + 1, step):
        w = seq[i : i + window]
        gc = w.count("G") + w.count("C")
        at = w.count("A") + w.count("T")
        vals.append(round(gc / (gc + at) * 100, 2) if gc + at else None)
    return {"window": window, "step": step, "values": vals}


def _melting(seq: str) -> Dict[str, Any]:
    out: Dict[str, Any] = {"wallace": None, "gc_formula": None, "nearest_neighbor": None,
                           "conditions": "Na+ 50 mM, oligo 250 nM, no Mg2+ or dNTPs"}
    if not set(seq) <= set("ACGT") or len(seq) < 4:
        out["note"] = "Melting temperature needs at least 4 unambiguous bases (A, C, G, T)."
        return out
    n = len(seq)
    if n <= 30:  # a rule of thumb for short oligos; meaningless for long DNA (it just adds up bases)
        try:
            out["wallace"] = round(float(mt.Tm_Wallace(seq)), 2)
        except Exception:
            pass
    if n >= 50:  # empirical %GC formula, meant for longer sequences
        try:
            out["gc_formula"] = round(float(mt.Tm_GC(seq, Na=50)), 2)
        except Exception:
            pass
    if 8 <= len(seq) <= 120:
        try:
            out["nearest_neighbor"] = round(float(mt.Tm_NN(seq, Na=50, dnac1=250, dnac2=0)), 2)
        except Exception:
            pass
    else:
        out["note"] = "Nearest-neighbour Tm is calculated for 8-120 nt (primer/probe sized) sequences."
    return out


def _primer_notes(seq: str, gc: Optional[float]) -> List[str]:
    notes: List[str] = []
    n = len(seq)
    if n > 60:
        return notes
    if n < 18 or n > 30:
        notes.append(f"Length {n} nt is outside the usual primer range of 18-30 nt.")
    if gc is not None and not 40 <= gc <= 60:
        notes.append(f"GC content {gc:.1f}% is outside the usual 40-60% range.")
    if seq and seq[-1] not in "GC":
        notes.append("The 3' end is not G or C (a GC clamp helps priming).")
    for base in "ACGT":
        if base * 4 in seq:
            notes.append(f"Run of 4 or more {base} found, which can cause mispriming.")
            break
    rc = str(Seq(seq).reverse_complement())
    if n >= 8 and rc == seq:
        notes.append("Sequence is its own reverse complement (palindromic), so it can self-anneal.")
    return notes


def _restriction(seq: str) -> List[Dict[str, Any]]:
    batch = RestrictionBatch(ENZYMES)
    found = Analysis(batch, Seq(seq), linear=True).full()
    rows = []
    for enzyme, positions in found.items():
        rows.append(
            {"enzyme": str(enzyme), "site": str(enzyme.site), "count": len(positions),
             "positions": [int(p) for p in positions][:50]}
        )
    rows.sort(key=lambda r: (r["count"] == 0, r["count"], r["enzyme"]))
    return rows


def calculate(raw: str, start: Optional[int] = None, end: Optional[int] = None) -> Dict[str, Any]:
    from .pipeline import clean_sequence  # local import keeps modules independent

    full = clean_sequence(raw).replace("U", "T")
    if not full:
        raise ValueError("No sequence letters found.")
    if len(full) > MAX_LEN:
        raise ValueError(f"Sequence too long (max {MAX_LEN:,}).")
    bad = sorted(set(full) - IUPAC_DNA)
    if bad:
        raise ValueError(f"Not a DNA/RNA sequence (unexpected letters: {''.join(bad)}).")

    s = 1 if start is None else int(start)
    e = len(full) if end is None else int(end)
    if not (1 <= s <= e <= len(full)):
        raise ValueError(f"Region must satisfy 1 <= start <= end <= {len(full):,}.")
    seq = full[s - 1 : e]
    n = len(seq)

    counts = {b: seq.count(b) for b in "ACGT"}
    ambiguous = n - sum(counts.values())
    unamb = sum(counts.values())
    gc_n, at_n = counts["G"] + counts["C"], counts["A"] + counts["T"]
    gc = gc_n / unamb * 100 if unamb else None
    at = at_n / unamb * 100 if unamb else None

    mw_ss = mw_ds = None
    if ambiguous == 0:
        try:
            mw_ss = round(float(molecular_weight(seq, "DNA")), 2)
            mw_ds = round(float(molecular_weight(seq, "DNA", double_stranded=True)), 2)
        except Exception:
            pass

    cpg = seq.count("CG")
    cpg_oe = _ratio(cpg * n, counts["C"] * counts["G"])

    bio = Seq(seq)
    rc = bio.reverse_complement()
    frames = []
    for strand, ss in ((1, bio), (-1, rc)):
        for f in range(3):
            sub = str(ss[f:])
            sub = sub[: len(sub) - len(sub) % 3]
            prot = str(Seq(sub).translate()) if sub else ""
            frames.append({"frame": f"{'+' if strand == 1 else '-'}{f + 1}", **_cap(prot)})

    return {
        "region": {"start": s, "end": e, "length": n, "full_length": len(full)},
        "counts": {**counts, "ambiguous": ambiguous},
        "gc_percent": gc,
        "at_percent": at,
        "gc_skew": _ratio(counts["G"] - counts["C"], counts["G"] + counts["C"]),
        "at_skew": _ratio(counts["A"] - counts["T"], counts["A"] + counts["T"]),
        "molecular_weight": {"single_stranded": mw_ss, "double_stranded": mw_ds},
        "melting_temp": _melting(seq),
        "cpg": {"count": cpg, "observed_expected": cpg_oe},
        "cpg_islands": dna_extras.cpg_islands(seq)["islands"],
        "cpg_criteria": dna_extras.cpg_islands(seq)["criteria"],
        "dinucleotides": dna_extras.dinucleotides(seq)["cells"],
        "codon_usage": dna_extras.codon_usage(seq),
        "gc_profile": _gc_profile(seq),
        "sequence": _cap(seq),
        "complement": _cap(str(bio.complement())),
        "reverse": _cap(seq[::-1]),
        "reverse_complement": _cap(str(rc)),
        "rna": _cap(seq.replace("T", "U")),
        "translation": frames,
        "restriction": _restriction(seq),
        "primer_notes": _primer_notes(seq, gc),
    }
