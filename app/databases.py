"""
Gene / protein database lookups for BioSeq Lab.

Given a BLAST hit accession (or a gene symbol typed by the user) this queries:
  NCBI Gene, Ensembl, UniProt, AlphaFold DB, PDB (via UniProt cross-refs),
  KEGG, Reactome and ClinVar.

Every source is wrapped so one failing service never breaks the others; the
result reports a status (ok / empty / error / skipped) per source.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from typing import Any, Callable, Dict, List, Optional

from Bio import Entrez

UA = "bioseq-lab/1.0 (educational project)"
TIMEOUT = 20

SYMBOL_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,40}$")
TAXID_RE = re.compile(r"^\d{1,9}$")
ACCESSION_RE = re.compile(r"^[A-Za-z0-9_.\-]{3,30}$")
UNIPROT_RE = re.compile(r"^[A-Z0-9]{6,10}$")


# --------------------------------------------------------------------------
# HTTP / Entrez helpers
# --------------------------------------------------------------------------
def http_get(url: str, accept: str = "application/json", timeout: int = TIMEOUT, max_bytes: int = 12_000_000) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError("response too large")
    return data


def http_json(url: str, **kw: Any) -> Any:
    return json.loads(http_get(url, **kw))


def _entrez_json(fn: Callable[..., Any], **kw: Any) -> Dict[str, Any]:
    kw["retmode"] = "json"
    handle = fn(**kw)
    raw = handle.read()
    handle.close()
    return json.loads(raw)


# --------------------------------------------------------------------------
# NCBI Gene
# --------------------------------------------------------------------------
def _gene_summary(gene_id: str) -> Optional[Dict[str, Any]]:
    data = _entrez_json(Entrez.esummary, db="gene", id=str(gene_id))
    s = data.get("result", {}).get(str(gene_id))
    if not s:
        return None
    org = s.get("organism") or {}
    return {
        "gene_id": str(gene_id),
        "symbol": s.get("name"),
        "name": s.get("description"),
        "chromosome": s.get("chromosome"),
        "map_location": s.get("maplocation"),
        "aliases": s.get("otheraliases"),
        "summary": s.get("summary"),
        "organism": org.get("scientificname"),
        "common_name": org.get("commonname"),
        "taxid": str(org.get("taxid") or ""),
    }


def ncbi_gene_from_accession(accession: str, seq_type: str) -> Optional[Dict[str, Any]]:
    db = "protein" if seq_type == "Protein" else "nuccore"
    ids = _entrez_json(Entrez.esearch, db=db, term=accession, retmax=1).get("esearchresult", {}).get("idlist", [])
    if not ids:
        return None
    link = _entrez_json(Entrez.elink, dbfrom=db, db="gene", id=ids[0])
    gene_ids: List[str] = []
    for ls in link.get("linksets", []):
        for lsdb in ls.get("linksetdbs", []):
            gene_ids += [str(x) for x in lsdb.get("links", [])]
    return _gene_summary(gene_ids[0]) if gene_ids else None


def ncbi_gene_from_symbol(symbol: str, taxid: str) -> Optional[Dict[str, Any]]:
    term = f"{symbol}[Gene Name] AND {taxid}[Taxonomy ID]"
    ids = _entrez_json(Entrez.esearch, db="gene", term=term, retmax=1).get("esearchresult", {}).get("idlist", [])
    return _gene_summary(ids[0]) if ids else None


# --------------------------------------------------------------------------
# UniProt (also supplies PDB entries, GO terms and KEGG ids)
# --------------------------------------------------------------------------
def uniprot(symbol: str, taxid: str) -> Optional[Dict[str, Any]]:
    def query(extra: str) -> List[Dict[str, Any]]:
        q = f"gene_exact:{symbol} AND organism_id:{taxid}{extra}"
        url = "https://rest.uniprot.org/uniprotkb/search?" + urllib.parse.urlencode({"query": q, "format": "json", "size": 1})
        return http_json(url, timeout=30).get("results", [])

    results = query(" AND reviewed:true") or query("")
    if not results:
        return None
    r = results[0]

    desc = r.get("proteinDescription", {})
    name_block = desc.get("recommendedName") or (desc.get("submissionNames") or [{}])[0]
    name = (name_block.get("fullName") or {}).get("value")

    function = None
    for c in r.get("comments", []):
        if c.get("commentType") == "FUNCTION" and c.get("texts"):
            function = c["texts"][0].get("value")
            break

    domains = []
    for f in r.get("features", []):
        if f.get("type") == "Domain":
            loc = f.get("location", {})
            domains.append(
                {
                    "name": f.get("description"),
                    "start": (loc.get("start") or {}).get("value"),
                    "end": (loc.get("end") or {}).get("value"),
                }
            )

    go: Dict[str, List[str]] = {"F": [], "P": [], "C": []}
    pdb: List[Dict[str, Any]] = []
    kegg: List[str] = []
    for x in r.get("uniProtKBCrossReferences", []):
        db = x.get("database")
        props = {p.get("key"): p.get("value") for p in x.get("properties", [])}
        if db == "GO":
            aspect, _, label = (props.get("GoTerm") or "").partition(":")
<<<<<<< HEAD
            if aspect in go and label and len(go[aspect]) < 80:
=======
            if aspect in go and label and len(go[aspect]) < 6:
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
                go[aspect].append(label)
        elif db == "PDB":
            pdb.append({"id": x.get("id"), "method": props.get("Method"), "resolution": props.get("Resolution"), "chains": props.get("Chains")})
        elif db == "KEGG":
            kegg.append(x.get("id"))

    genes = r.get("genes") or [{}]
    return {
        "accession": r.get("primaryAccession"),
        "entry_name": r.get("uniProtkbId"),
        "reviewed": str(r.get("entryType", "")).startswith("UniProtKB reviewed"),
        "protein_name": name,
        "gene": (genes[0].get("geneName") or {}).get("value"),
        "organism": (r.get("organism") or {}).get("scientificName"),
        "length": (r.get("sequence") or {}).get("length"),
        "function": function,
<<<<<<< HEAD
        "domains": domains[:40],
        "go": {"function": go["F"], "process": go["P"], "component": go["C"]},
        "pdb_count": len(pdb),
        "pdb": pdb[:60],
=======
        "domains": domains[:8],
        "go": {"function": go["F"], "process": go["P"], "component": go["C"]},
        "pdb_count": len(pdb),
        "pdb": pdb[:8],
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
        "kegg_ids": kegg,
    }


# --------------------------------------------------------------------------
# Ensembl
# --------------------------------------------------------------------------
def ensembl(symbol: str, organism: str) -> Optional[Dict[str, Any]]:
    species = urllib.parse.quote(organism.lower().replace(" ", "_"))
    sym = urllib.parse.quote(symbol)
    try:
        xrefs = http_json(f"https://rest.ensembl.org/xrefs/symbol/{species}/{sym}?object_type=gene")
    except urllib.error.HTTPError as exc:
        if exc.code in (400, 404):
            return None
        raise
    gene_id = next((x.get("id") for x in xrefs if x.get("type") == "gene"), None)
    if not gene_id:
        return None
    g = http_json(f"https://rest.ensembl.org/lookup/id/{urllib.parse.quote(gene_id)}?expand=1")
    transcripts = g.get("Transcript") or []
    return {
        "id": g.get("id"),
        "name": g.get("display_name"),
        "description": g.get("description"),
        "biotype": g.get("biotype"),
        "chromosome": g.get("seq_region_name"),
        "start": g.get("start"),
        "end": g.get("end"),
        "strand": g.get("strand"),
        "assembly": g.get("assembly_name"),
        "transcript_count": len(transcripts),
        "transcripts": [
            {"id": t.get("id"), "biotype": t.get("biotype"), "canonical": bool(t.get("is_canonical")), "length": t.get("length")}
<<<<<<< HEAD
            for t in transcripts[:80]
=======
            for t in transcripts[:6]
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
        ],
    }


# --------------------------------------------------------------------------
# AlphaFold DB
# --------------------------------------------------------------------------
def alphafold(accession: str) -> Optional[Dict[str, Any]]:
    data = http_json(f"https://alphafold.ebi.ac.uk/api/prediction/{urllib.parse.quote(accession)}")
    if not data:
        return None
    e = data[0]
    return {
        "entry_id": e.get("entryId"),
        "accession": e.get("uniprotAccession", accession),
        "description": e.get("uniprotDescription"),
        "mean_plddt": e.get("globalMetricValue"),
        "model_date": e.get("modelCreatedDate"),
        "version": e.get("latestVersion"),
    }


@lru_cache(maxsize=8)
def alphafold_pdb_text(accession: str) -> str:
    """Download the predicted model (PDB text). Only alphafold.ebi.ac.uk is allowed."""
    if not UNIPROT_RE.match(accession):
        raise ValueError("bad accession")
    data = http_json(f"https://alphafold.ebi.ac.uk/api/prediction/{accession}")
    url = data[0].get("pdbUrl", "") if data else ""
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or parsed.hostname != "alphafold.ebi.ac.uk":
        raise ValueError("unexpected structure host")
    return http_get(url, accept="text/plain", timeout=30).decode("utf-8", "replace")


# --------------------------------------------------------------------------
# KEGG and Reactome pathways
# --------------------------------------------------------------------------
def kegg_gene_id_from_ncbi(gene_id: str) -> Optional[str]:
    try:
        txt = http_get(f"https://rest.kegg.jp/conv/genes/ncbi-geneid:{urllib.parse.quote(str(gene_id))}", accept="text/plain").decode()
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise
    for line in txt.splitlines():
        parts = line.split("\t")
        if len(parts) == 2:
            return parts[1]
    return None


<<<<<<< HEAD
def _kegg_text(url: str) -> str:
    """KEGG answers 404 (or 400) when there is nothing to return; treat that as empty."""
    try:
        return http_get(url, accept="text/plain").decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        if exc.code in (400, 404):
            return ""
        raise


@lru_cache(maxsize=16)
def _kegg_pathway_names(org: str) -> Dict[str, str]:
    """All pathway names for one KEGG organism (e.g. hsa), from a single request."""
    names: Dict[str, str] = {}
    for ln in _kegg_text(f"https://rest.kegg.jp/list/pathway/{org}").splitlines():
        if "\t" in ln:
            pid, label = ln.split("\t", 1)
            names[pid.replace("path:", "")] = label.rsplit(" - ", 1)[0]
    if not names:
        raise ValueError("empty KEGG pathway list")  # not cached, so it is retried next time
    return names


def kegg(kegg_id: str) -> Optional[Dict[str, Any]]:
    # Keep ':' literal: KEGG answers 404 to the percent-encoded form (hsa%3A7157).
    kid = urllib.parse.quote(kegg_id, safe=":")
    txt = _kegg_text(f"https://rest.kegg.jp/link/pathway/{kid}")  # 404 = no linked pathways
    ids = [ln.split("\t")[1].replace("path:", "") for ln in txt.splitlines() if "\t" in ln][:12]
    if not ids:
        return None
    m = re.match(r"([a-z]+)\d+", ids[0])
    try:
        names = _kegg_pathway_names(m.group(1)) if m else {}
    except Exception:
        names = {}
    return {"kegg_gene": kegg_id, "pathways": [{"id": i, "name": names.get(i, i)} for i in ids]}
=======
def kegg(kegg_id: str) -> Optional[Dict[str, Any]]:
    # Keep ':' literal: KEGG answers 404 to the percent-encoded form (hsa%3A7157).
    kid = urllib.parse.quote(kegg_id, safe=":")
    try:
        txt = http_get(f"https://rest.kegg.jp/link/pathway/{kid}", accept="text/plain").decode()
    except urllib.error.HTTPError as exc:
        if exc.code == 404:  # KEGG uses 404 for "no linked pathways"
            return None
        raise
    ids = [ln.split("\t")[1] for ln in txt.splitlines() if "\t" in ln][:10]  # KEGG allows 10 entries per call
    if not ids:
        return None
    try:
        names = http_get("https://rest.kegg.jp/list/" + "+".join(ids), accept="text/plain").decode()
    except urllib.error.HTTPError:
        names = ""
    pathways = []
    for ln in names.splitlines():
        if "\t" in ln:
            pid, label = ln.split("\t", 1)
            pathways.append({"id": pid.replace("path:", ""), "name": label.rsplit(" - ", 1)[0]})
    if not pathways:  # names unavailable: still show the pathway ids
        pathways = [{"id": i.replace("path:", ""), "name": i.replace("path:", "")} for i in ids]
    return {"kegg_gene": kegg_id, "pathways": pathways}
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af


def reactome(accession: str) -> Optional[Dict[str, Any]]:
    data = http_json(f"https://reactome.org/ContentService/data/mapping/UniProt/{urllib.parse.quote(accession)}/pathways", timeout=25)
    if not data:
        return None
    return {
        "pathways": [
            {"id": p.get("stId"), "name": p.get("displayName"), "species": p.get("speciesName")} for p in data[:12]
        ],
        "total": len(data),
    }


# --------------------------------------------------------------------------
<<<<<<< HEAD
# GTEx eQTL (human). Values are passed through exactly as the API returns them.
# --------------------------------------------------------------------------
GTEX_BASE = "https://gtexportal.org/api/v2"
GTEX_DATASET = "gtex_v8"
GTEX_PAGE = 250
GTEX_MAX_PAGES = 12  # up to 3,000 rows


def _gtex_get(path: str, params: Dict[str, Any]) -> tuple:
    url = f"{GTEX_BASE}{path}?" + urllib.parse.urlencode(params)
    try:
        return url, http_json(url, timeout=45)
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", "replace")[:200]
        except Exception:
            pass
        raise RuntimeError(f"GTEx returned HTTP {exc.code} for {path}. {body}".strip()) from exc


def _gtex_rows(payload: Any) -> List[Dict[str, Any]]:
    if isinstance(payload, list):
        return payload
    return payload.get("data", []) if isinstance(payload, dict) else []


def gtex_eqtl(symbol: str) -> Optional[Dict[str, Any]]:
    from datetime import datetime, timezone

    _, genes = _gtex_get("/reference/gene", {"geneId": symbol, "itemsPerPage": 50})
    gene = next((g for g in _gtex_rows(genes) if str(g.get("geneSymbol", "")).upper() == symbol.upper()), None)
    if not gene or not gene.get("gencodeId"):
        return None
    gencode_id = gene["gencodeId"]

    rows: List[Dict[str, Any]] = []
    first_url, total, page = None, None, 0
    while page < GTEX_MAX_PAGES:
        url, payload = _gtex_get(
            "/association/singleTissueEqtl",
            {"gencodeId": gencode_id, "datasetId": GTEX_DATASET, "itemsPerPage": GTEX_PAGE, "page": page},
        )
        first_url = first_url or url
        batch = _gtex_rows(payload)
        rows += batch
        paging = (payload.get("paging_info") or payload.get("pagingInfo") or {}) if isinstance(payload, dict) else {}
        total = paging.get("totalNumberOfItems", total)
        pages = paging.get("numberOfPages")
        page += 1
        if not batch or (pages is not None and page >= pages) or len(batch) < GTEX_PAGE:
            break

    def pval(r: Dict[str, Any]) -> float:
        try:
            return float(r.get("pValue"))
        except (TypeError, ValueError):
            return float("inf")

    per_tissue: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        t = r.get("tissueSiteDetailId", "unknown")
        entry = per_tissue.setdefault(t, {"tissue": t, "count": 0, "min_p": None})
        entry["count"] += 1
        if entry["min_p"] is None or pval(r) < entry["min_p"]:
            entry["min_p"] = pval(r)
    tissues = sorted(per_tissue.values(), key=lambda x: (x["min_p"] is None, x["min_p"]))

    slim = [
        {
            "tissue": r.get("tissueSiteDetailId"),
            "variant_id": r.get("variantId"),
            "rsid": r.get("snpId"),
            "p_value": r.get("pValue"),
            "nes": r.get("nes"),
            "pos": r.get("pos"),
        }
        for r in sorted(rows, key=pval)
    ]
    return {
        "gene_symbol": gene.get("geneSymbol"),
        "gencode_id": gencode_id,
        "dataset": GTEX_DATASET,
        "total_reported": total,
        "rows_fetched": len(rows),
        "complete": total is None or len(rows) >= total,
        "tissue_count": len(tissues),
        "tissues": tissues,
        "rows": slim,
        "api_url": first_url,
        "retrieved_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
    }


# --------------------------------------------------------------------------
=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
# ClinVar (human only)
# --------------------------------------------------------------------------
def clinvar(symbol: str) -> Optional[Dict[str, Any]]:
    def count(term: str, retmax: int = 0) -> Dict[str, Any]:
        return _entrez_json(Entrez.esearch, db="clinvar", term=term, retmax=retmax).get("esearchresult", {})

    total = int(count(f"{symbol}[gene]").get("count", 0))
    if total == 0:
        return None
    path = count(f"{symbol}[gene] AND pathogenic[clinsig]", retmax=5)
    ids = path.get("idlist", [])
    recent = []
    if ids:
        summ = _entrez_json(Entrez.esummary, db="clinvar", id=",".join(ids)).get("result", {})
        for uid in ids:
            s = summ.get(uid, {})
            cls = (s.get("germline_classification") or s.get("clinical_significance") or {}).get("description")
            recent.append({"uid": uid, "title": s.get("title"), "accession": s.get("accession"), "classification": cls})
    return {"total": total, "pathogenic": int(path.get("count", 0)), "examples": recent}


# --------------------------------------------------------------------------
# Orchestrator
# --------------------------------------------------------------------------
def _safe(fn: Callable[..., Any], *args: Any) -> Dict[str, Any]:
    try:
        data = fn(*args)
        return {"status": "ok", "data": data} if data else {"status": "empty"}
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return {"status": "empty"}
        return {"status": "error", "error": f"HTTP {exc.code} from {exc.url.split('/')[2] if exc.url else 'service'}"}
    except Exception as exc:
        return {"status": "error", "error": f"{type(exc).__name__}: {str(exc)[:140]}"}


def _skipped(reason: str) -> Dict[str, Any]:
    return {"status": "skipped", "reason": reason}


def run_lookup(
    accession: Optional[str] = None,
    seq_type: Optional[str] = None,
    symbol: Optional[str] = None,
    taxid: Optional[str] = None,
) -> Dict[str, Any]:
    src: Dict[str, Dict[str, Any]] = {}

    # 1. NCBI Gene: from a BLAST accession, or from a symbol the user typed
    gene = None
    if symbol:
        src["ncbi_gene"] = _safe(ncbi_gene_from_symbol, symbol, taxid or "9606")
    elif accession:
        src["ncbi_gene"] = _safe(ncbi_gene_from_accession, accession, seq_type or "DNA")
    else:
        src["ncbi_gene"] = _skipped("Needs a BLAST hit or a gene symbol.")
    if src["ncbi_gene"]["status"] == "ok":
        gene = src["ncbi_gene"]["data"]
        symbol = symbol or gene.get("symbol")
        taxid = gene.get("taxid") or taxid
    taxid = taxid or "9606"
    organism = (gene or {}).get("organism")

<<<<<<< HEAD
    names = ["ensembl", "uniprot", "alphafold", "pdb", "kegg", "reactome", "clinvar", "gtex_eqtl"]
=======
    names = ["ensembl", "uniprot", "alphafold", "pdb", "kegg", "reactome", "clinvar"]
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
    if not symbol:
        why = "No gene was linked to this sequence. Type a gene symbol in the lookup box."
        for n in names:
            src[n] = _skipped(why)
        return {"query": {"symbol": None, "taxid": taxid, "organism": organism}, "sources": src}

    # 2. UniProt first: it provides accession, PDB entries and KEGG ids
    src["uniprot"] = _safe(uniprot, symbol, taxid)
    uni = src["uniprot"].get("data")
    acc = uni.get("accession") if uni else None

    # PDB entries come from UniProt cross-references (no extra request)
    if uni and uni.get("pdb"):
        src["pdb"] = {"status": "ok", "data": {"total": uni["pdb_count"], "entries": uni["pdb"]}}
    else:
        src["pdb"] = {"status": "empty"} if uni else _skipped("Needs a UniProt entry.")

    # 3. Everything else in parallel
    jobs: Dict[str, Any] = {}
    kegg_id = (uni or {}).get("kegg_ids", [None])[0] if uni and uni.get("kegg_ids") else None

    def kegg_task() -> Optional[Dict[str, Any]]:
        result = None
        if kegg_id:
            try:
                result = kegg(kegg_id)
            except Exception:
                result = None
        if result is None and gene:
            kid = kegg_gene_id_from_ncbi(gene["gene_id"])
            if kid and kid != kegg_id:
                result = kegg(kid)
        return result

    with ThreadPoolExecutor(max_workers=5) as ex:
        if organism:
            jobs["ensembl"] = ex.submit(_safe, ensembl, symbol, organism)
        else:
            src["ensembl"] = _skipped("Organism unknown.")
        if acc:
            jobs["alphafold"] = ex.submit(_safe, alphafold, acc)
            jobs["reactome"] = ex.submit(_safe, reactome, acc)
        else:
            src["alphafold"] = src["reactome"] = _skipped("Needs a UniProt entry.")
        if kegg_id or gene:
            jobs["kegg"] = ex.submit(_safe, kegg_task)
        else:
            src["kegg"] = _skipped("Needs a KEGG gene id.")
        if taxid == "9606":
            jobs["clinvar"] = ex.submit(_safe, clinvar, symbol)
        else:
            src["clinvar"] = _skipped("ClinVar covers human variants only.")
<<<<<<< HEAD
        if taxid == "9606":
            jobs["gtex_eqtl"] = ex.submit(_safe, gtex_eqtl, symbol)
        else:
            src["gtex_eqtl"] = _skipped("GTEx covers human tissues only.")
=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
        for name, fut in jobs.items():
            src[name] = fut.result()

    return {
        "query": {"symbol": symbol, "taxid": taxid, "organism": organism, "uniprot": acc},
<<<<<<< HEAD
        "sources": {n: src[n] for n in ["ncbi_gene", "ensembl", "uniprot", "alphafold", "pdb", "kegg", "reactome", "clinvar", "gtex_eqtl"]},
=======
        "sources": {n: src[n] for n in ["ncbi_gene", "ensembl", "uniprot", "alphafold", "pdb", "kegg", "reactome", "clinvar"]},
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
    }
