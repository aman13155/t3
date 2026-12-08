"""
Protein structure prediction for BioSeq Lab.

AlphaFold itself needs a GPU and ~2 TB of sequence databases, so it cannot run on a
Render web service. Two practical routes are used instead:

  * AlphaFold DB   - precomputed AlphaFold models for known proteins (see databases.py)
  * ESMFold        - a fast AlphaFold-class predictor with a free public API, for
                     NEW sequences up to 400 residues (this module)

For AlphaFold2 on a brand-new sequence of any length, use the ColabFold notebook.
"""
from __future__ import annotations

import urllib.error
import urllib.request
from functools import lru_cache
from typing import Any, Dict, List

ESMFOLD_URL = "https://api.esmatlas.com/foldSequence/v1/pdb/"
UA = "bioseq-lab/1.0 (educational project)"
AMINO = set("ACDEFGHIKLMNPQRSTVWY")
MIN_LEN, MAX_LEN = 16, 400


def validate_for_folding(seq: str) -> str:
    seq = "".join(seq.split()).upper()
    if not seq:
        raise ValueError("Empty sequence.")
    bad = sorted(set(seq) - AMINO)
    if bad:
        raise ValueError(f"Not a standard protein sequence (unexpected letters: {''.join(bad)}).")
    if len(seq) < MIN_LEN:
        raise ValueError(f"Sequence too short to fold (minimum {MIN_LEN} aa).")
    if len(seq) > MAX_LEN:
        raise ValueError(
            f"Sequence is {len(seq)} aa; the free ESMFold service accepts up to {MAX_LEN} aa. "
            "Use ColabFold (AlphaFold2) for longer proteins."
        )
    return seq


def normalize_bfactors(pdb: str) -> str:
    """Make sure the B-factor column holds pLDDT on a 0-100 scale."""
    best = 0.0
    for line in pdb.splitlines():
        if line.startswith("ATOM") and len(line) >= 66:
            try:
                best = max(best, float(line[60:66]))
            except ValueError:
                pass
    if best == 0.0 or best > 1.0:
        return pdb
    out: List[str] = []
    for line in pdb.splitlines():
        if line.startswith(("ATOM", "HETATM")) and len(line) >= 66:
            try:
                line = line[:60] + f"{float(line[60:66]) * 100:6.2f}" + line[66:]
            except ValueError:
                pass
        out.append(line)
    return "\n".join(out) + "\n"


def confidence_summary(pdb: str) -> Dict[str, Any]:
    vals = [
        float(line[60:66])
        for line in pdb.splitlines()
        if line.startswith("ATOM") and line[12:16] == " CA " and len(line) >= 66
    ]
    if not vals:
        return {"residues": 0, "mean_plddt": None, "bins": {}}
    n = len(vals)
    bins = {
        "very_high": sum(v > 90 for v in vals) / n * 100,
        "confident": sum(70 < v <= 90 for v in vals) / n * 100,
        "low": sum(50 < v <= 70 for v in vals) / n * 100,
        "very_low": sum(v <= 50 for v in vals) / n * 100,
    }
    return {"residues": n, "mean_plddt": sum(vals) / n, "bins": bins}


@lru_cache(maxsize=16)
def _esmfold(seq: str) -> str:
    req = urllib.request.Request(
        ESMFOLD_URL,
        data=seq.encode(),
        headers={"Content-Type": "text/plain", "User-Agent": UA},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            pdb = resp.read(10_000_000).decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"ESMFold service returned HTTP {exc.code}. Try again in a minute.") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Could not reach the ESMFold service ({exc.reason}).") from exc
    if "ATOM" not in pdb:
        raise RuntimeError("ESMFold did not return a structure.")
    return pdb


def predict(sequence: str) -> Dict[str, Any]:
    seq = validate_for_folding(sequence)
    pdb = normalize_bfactors(_esmfold(seq))
    info = confidence_summary(pdb)
    return {
        "source": "ESMFold (ESM Metagenomic Atlas API)",
        "sequence": seq,
        "length": len(seq),
        "pdb": pdb,
        "mean_plddt": info["mean_plddt"],
        "bins": info["bins"],
    }
