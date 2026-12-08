# BioSeq Lab

Your notebook (`computational_biology_lessons.ipynb`) as a web app:

- **Backend** – FastAPI + Biopython (`app/pipeline.py` is the notebook's QC → ORF → BLAST → annotation pipeline, returning JSON)
- **Frontend** – plain HTML/CSS/JS + Three.js (no build step). A 3D helix is built from your real bases and reacts to typing, mouse, scroll and analysis events.

## Run locally

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
export NCBI_EMAIL="you@example.com"
uvicorn app.main:app --reload
# open http://localhost:8000
```

## Deploy on Render

1. Push this folder to a GitHub repo.
2. Render dashboard → **New → Blueprint** → pick the repo (it reads `render.yaml`).
   (Or **New → Web Service** with build `pip install -r requirements.txt`, start `uvicorn app.main:app --host 0.0.0.0 --port $PORT`.)
3. Set the `NCBI_EMAIL` environment variable to your real email (NCBI requires it).
4. Deploy. Health check path is `/api/health`.

## API

| Method | Path | What it does |
|---|---|---|
| POST | `/api/analyze` | QC + composition + ORFs (instant) |
| POST | `/api/blast` | Starts a BLAST job, returns `job_id` |
| GET | `/api/blast/{job_id}` | Poll: `queued` / `running` / `done` / `error` |
| POST | `/api/lookup` | Gene/protein database lookup from a BLAST accession or a gene symbol; returns `job_id` |
| GET | `/api/jobs/{job_id}` | Poll any job (BLAST or lookup) |
| GET | `/api/structure/{uniprot}` | AlphaFold model (PDB text) for the 3D viewer |
| POST | `/api/predict` | Fold a protein (16-400 aa) with ESMFold; returns `job_id`, result has the PDB text and mean pLDDT |
| GET | `/api/samples` | The DNA and protein from the notebook |
| GET | `/api/health` | Render health check |

## Databases

After BLAST, the top hit is looked up automatically (or type a gene symbol and organism in the lookup box):

| Source | What you get |
|---|---|
| NCBI Gene | symbol, name, chromosome, aliases, summary |
| Ensembl | gene ID, location, biotype, transcripts (vertebrates) |
| UniProt | protein name, function, domains, GO terms |
| AlphaFold | predicted 3D model, shown in an interactive viewer coloured by confidence (pLDDT) |
| PDB | experimental structures (taken from UniProt cross-references) |
| KEGG | pathways |
| Reactome | pathways |
| ClinVar | variant counts and pathogenic examples (human only) |

Each source reports found / no match / error / skipped, so one service being down never breaks the others.

## Structure prediction

- **AlphaFold DB** - precomputed AlphaFold models for known proteins. Shown automatically after a database lookup, or enter a UniProt accession in the "Predict 3D protein structure" card.
- **ESMFold** - folds a brand-new protein or a translated ORF (16-400 aa) through the free ESM Atlas API. This is the practical stand-in for running AlphaFold, which needs a GPU and ~2 TB of databases and cannot run on a Render web service. For AlphaFold2 on any sequence, use the ColabFold notebook.
- **PyMOL** - PyMOL is a desktop program, so it is not run on the server. The page gives you a PyMOL-style viewer in the browser (3Dmol.js: cartoon / sticks / spheres / surface, colour by pLDDT, secondary structure or rainbow), plus **Download PDB** and **Download PyMOL script (.pml)**. To open it in PyMOL, put `predicted.pdb` and `predicted.pml` in one folder and run `@predicted.pml`. For a ray-traced image: `pymol -cq tools/render_pymol.py -- predicted.pdb predicted.png`.


## BLAST options

- **Fast search** (default): SwissProt for proteins, RefSeq RNA for DNA/RNA. Usually under a minute.
- Untick it for the full `nr` / `nt` databases (several minutes).
- Short peptides (< 30 aa) and short oligos (< 50 nt) automatically use relaxed settings so NCBI still returns hits.
- The page shows live progress and the NCBI request ID (RID), with a link to the result on NCBI.

<<<<<<< HEAD

## eQTL data (GTEx)

For human genes the database lookup also queries the **GTEx Portal API v2** (`/reference/gene` to get the versioned GENCODE ID, then `/association/singleTissueEqtl`, dataset `gtex_v8`, paged 250 rows at a time, up to 3,000 rows).

- p-values and effect sizes (NES) are shown exactly as GTEx returns them, not rounded.
- The card lists tissues with significant eQTLs, the 25 strongest associations, a link to the exact API request, the retrieval time, and a CSV download of every fetched row.
- Long texts (gene summary, protein function) and long lists (GO terms, transcripts, domains) have "show full text" / "show all" so nothing is silently cut off.


## DNA sequence calculator

For DNA or RNA input, a **DNA sequence calculator** card appears after *Analyze* (backend: `POST /api/dna`, all computed locally, nothing sent to other services). Choose a start and end to calculate on just part of the sequence.

- Length, GC / AT content, GC and AT skew, base counts
- Molecular weight (single strand and duplex) and a **mass <-> moles** converter (ng, pmol, molecules)
- Melting temperature: Wallace rule (4-30 nt), nearest-neighbor (8-120 nt, Allawi & SantaLucia 1997, 50 mM Na+, 250 nM oligo), GC formula (50 nt or more)
- Complement, reverse, reverse complement, RNA transcript (copy buttons)
- GC content along the sequence (sliding window chart)
- CpG count and observed/expected, CpG islands (Takai & Jones criteria: 500 bp or more, GC 55 % or more, o/e 0.65 or more; rule-based, boundaries approximate), dinucleotide frequency table
- Restriction sites for 20 common enzymes, with cut positions and fragment sizes
- Six-frame translation and codon usage
- Primer checks for sequences up to 60 nt

=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
## Notes

- NCBI BLAST takes 1 to 5 minutes (protein searches can be longer), so it runs as a background job. The page shows live progress and a link to the search on NCBI (RID). DNA/RNA uses megablast for speed.
- Jobs live in memory. On Render's free plan the service sleeps when idle and a restart drops running jobs; fine for a demo.
- BLAST is capped at 5,000 residues and 4 concurrent jobs to be polite to NCBI and your free instance.

## Theme

Light theme by default with a dark toggle in the nav (remembered in your browser). Mouse effects: cursor follower, spotlight on cards, 3D card tilt, magnetic buttons, click ripple, and floating 3D solids that shift with the pointer. All are switched off for `prefers-reduced-motion` and touch devices.

## Changes from the notebook

- Sequence type detection: DNA with `N` or other IUPAC codes was being classed as Protein. Fixed.
- Molecular weight: the notebook passed `"dna"` (lower-case) to Biopython, which raises, so it always reported 0 Da. Now passes `"DNA"` / `"RNA"` / `"protein"`.
- ORFs always run for DNA/RNA (the notebook only ran them for novel sequences), and nested ATGs inside an ORF are skipped.
