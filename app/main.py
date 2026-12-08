"""FastAPI backend: wraps the notebook pipeline and serves the 3D frontend."""
from __future__ import annotations

import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

<<<<<<< HEAD
from . import databases, dna, pipeline, samples, structure
=======
from . import databases, pipeline, samples, structure
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af

app = FastAPI(title="BioSeq Lab", version="2.0.0")
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


class AnalyzeRequest(BaseModel):
    sequence: str = Field(..., min_length=1, max_length=200_000)
    seq_type: Optional[str] = Field(None, pattern="^(DNA|RNA|Protein)$")
    min_orf: int = Field(100, ge=30, le=3000)


class BlastRequest(BaseModel):
    sequence: str = Field(..., min_length=1, max_length=200_000)
    seq_type: Optional[str] = Field(None, pattern="^(DNA|RNA|Protein)$")
    fast: bool = True


<<<<<<< HEAD
class DnaRequest(BaseModel):
    sequence: str = Field(..., min_length=1, max_length=200_000)
    start: Optional[int] = Field(None, ge=1)
    end: Optional[int] = Field(None, ge=1)


=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
class LookupRequest(BaseModel):
    accession: Optional[str] = Field(None, pattern=r"^[A-Za-z0-9_.\-]{3,30}$")
    seq_type: Optional[str] = Field(None, pattern="^(DNA|RNA|Protein)$")
    symbol: Optional[str] = Field(None, pattern=r"^[A-Za-z0-9_.\-]{1,40}$")
    taxid: Optional[str] = Field(None, pattern=r"^\d{1,9}$")


class PredictRequest(BaseModel):
    sequence: str = Field(..., min_length=1, max_length=5_000)


# ---- background jobs (BLAST takes 30 s - several minutes, lookups a few s) --
JOBS: Dict[str, Dict[str, Any]] = {}
JOBS_LOCK = threading.Lock()
EXECUTOR = ThreadPoolExecutor(max_workers=4)
MAX_ACTIVE_JOBS = 6
JOB_TTL = 3600


def _prune() -> None:
    now = time.time()
    for jid in [k for k, v in JOBS.items() if now - v["created"] > JOB_TTL]:
        JOBS.pop(jid, None)


def _run_job(job_id: str, fn: Callable[..., Any], args: tuple, progress: bool = False) -> None:
    def report(**info: Any) -> None:
        with JOBS_LOCK:
            JOBS[job_id].update(info)

    with JOBS_LOCK:
        JOBS[job_id]["status"] = "running"
    try:
        result = fn(*args, progress=report) if progress else fn(*args)
        with JOBS_LOCK:
            JOBS[job_id].update(status="done", result=result, finished=time.time())
    except Exception as exc:  # network / upstream errors
        with JOBS_LOCK:
            JOBS[job_id].update(status="error", error=str(exc)[:300], finished=time.time())


def _submit(kind: str, fn: Callable[..., Any], *args: Any, progress: bool = False) -> str:
    with JOBS_LOCK:
        _prune()
        active = sum(1 for j in JOBS.values() if j["status"] in ("queued", "running"))
        if active >= MAX_ACTIVE_JOBS:
            raise HTTPException(429, "Server is busy with other searches. Try again shortly.")
        job_id = uuid.uuid4().hex[:12]
        JOBS[job_id] = {"status": "queued", "kind": kind, "created": time.time()}
    EXECUTOR.submit(_run_job, job_id, fn, args, progress)
    return job_id


# ---- routes ----------------------------------------------------------------
@app.get("/api/health")
def health() -> Dict[str, str]:
    return {"status": "ok"}


@app.get("/api/samples")
def get_samples() -> Dict[str, str]:
    return {"dna": samples.DNA, "protein": samples.PROTEIN}


@app.post("/api/analyze")
def analyze(req: AnalyzeRequest) -> Dict[str, Any]:
    seq = pipeline.clean_sequence(req.sequence)
    if not seq:
        raise HTTPException(400, "No sequence letters found in the input.")
    if len(seq) > pipeline.MAX_QC_LENGTH:
        raise HTTPException(413, f"Sequence too long (max {pipeline.MAX_QC_LENGTH:,}).")
    return pipeline.quick_analysis(seq, req.seq_type, req.min_orf)


<<<<<<< HEAD
@app.post("/api/dna")
def dna_calc(req: DnaRequest) -> Dict[str, Any]:
    try:
        return dna.calculate(req.sequence, req.start, req.end)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
@app.post("/api/blast")
def start_blast(req: BlastRequest) -> Dict[str, str]:
    seq = pipeline.clean_sequence(req.sequence)
    qc = pipeline.validate_sequence(seq, req.seq_type)
    if not qc["is_valid"]:
        raise HTTPException(400, "Sequence failed QC: " + "; ".join(qc["issues"]))
    if len(seq) > pipeline.MAX_BLAST_LENGTH:
        raise HTTPException(413, f"BLAST limited to {pipeline.MAX_BLAST_LENGTH:,} residues on this server.")
    return {"job_id": _submit("blast", pipeline.database_search, seq, qc["seq_type"], req.fast, progress=True)}


@app.post("/api/lookup")
def start_lookup(req: LookupRequest) -> Dict[str, str]:
    if not req.accession and not req.symbol:
        raise HTTPException(400, "Provide a BLAST accession or a gene symbol.")
    return {"job_id": _submit("lookup", databases.run_lookup, req.accession, req.seq_type, req.symbol, req.taxid)}


@app.post("/api/predict")
def start_predict(req: PredictRequest) -> Dict[str, str]:
    try:
        seq = structure.validate_for_folding(pipeline.clean_sequence(req.sequence))
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return {"job_id": _submit("predict", structure.predict, seq)}


@app.get("/api/jobs/{job_id}")
@app.get("/api/blast/{job_id}")  # kept for compatibility
def job_status(job_id: str) -> Dict[str, Any]:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(404, "Unknown or expired job.")
        out: Dict[str, Any] = {"status": job["status"], "kind": job["kind"], "elapsed": round(time.time() - job["created"], 1)}
        for key in ("stage", "rid", "eta"):
            if key in job:
                out[key] = job[key]
        if job["status"] == "done":
            out["result"] = job["result"]
        if job["status"] == "error":
            out["error"] = job["error"]
        return out


@app.get("/api/structure/{accession}", response_class=PlainTextResponse)
def get_structure(accession: str) -> str:
    """AlphaFold model (PDB text) for a UniProt accession, proxied so the browser needs no CORS."""
    if not re.fullmatch(r"[A-Z0-9]{6,10}", accession):
        raise HTTPException(400, "Invalid UniProt accession.")
    try:
        return databases.alphafold_pdb_text(accession)
    except Exception:
        raise HTTPException(502, "Could not fetch the AlphaFold model.")


# Static frontend last, so /api/* wins.
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
