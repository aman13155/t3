"""
Extra DNA calculations used by dna.calculate(): CpG islands, dinucleotide
frequencies and codon usage. Pure Python / Biopython, no network.
"""
from __future__ import annotations

from collections import Counter
from typing import Any, Dict, List, Optional

from Bio.Seq import Seq

# Takai & Jones (2002) criteria: stricter than the older 50 % / 0.6 rule, which random DNA also meets
ISLAND_MIN_LEN, ISLAND_MIN_GC, ISLAND_MIN_OE, SCAN_WINDOW = 500, 55.0, 0.65, 200


def _ratio(num: float, den: float) -> Optional[float]:
    return num / den if den else None


def cpg_islands(seq: str) -> Dict[str, Any]:
    n = len(seq)
    c_total, g_total = seq.count("C"), seq.count("G")
    cpg_total = sum(1 for i in range(n - 1) if seq[i] == "C" and seq[i + 1] == "G")
    result: Dict[str, Any] = {
        "cpg_count": cpg_total,
        "obs_exp": _ratio(cpg_total * n, c_total * g_total),
        "islands": [],
        "criteria": f"length ≥ {ISLAND_MIN_LEN} bp, GC ≥ {ISLAND_MIN_GC:.0f} %, CpG observed/expected ≥ {ISLAND_MIN_OE} (Takai & Jones 2002)",
    }
    if n < 200:
        return result

    pc, pg, pcpg = [0], [0], [0]
    for i, ch in enumerate(seq):
        pc.append(pc[-1] + (ch == "C"))
        pg.append(pg[-1] + (ch == "G"))
        pcpg.append(pcpg[-1] + (1 if ch == "C" and i + 1 < n and seq[i + 1] == "G" else 0))

    W = SCAN_WINDOW
    hits = []
    for i in range(0, n - W + 1):
        c, g = pc[i + W] - pc[i], pg[i + W] - pg[i]
        cpg = pcpg[i + W - 1] - pcpg[i]  # CpG pairs fully inside the window
        if c and g and (c + g) / W * 100 >= ISLAND_MIN_GC and cpg * W / (c * g) >= ISLAND_MIN_OE:
            hits.append(i)

    regions: List[List[int]] = []
    for i in hits:
        if regions and i <= regions[-1][1]:
            regions[-1][1] = i + W
        else:
            regions.append([i, i + W])
    def stats(a: int, b: int) -> Dict[str, Any]:
        c, g = pc[b] - pc[a], pg[b] - pg[a]
        cpg = pcpg[b - 1] - pcpg[a]
        return {
            "start": a + 1,
            "end": b,
            "length": b - a,
            "gc_pct": (c + g) / (b - a) * 100,
            "obs_exp": _ratio(cpg * (b - a), c * g),
        }

    def left_ok(i: int) -> bool:  # base i is G/C and the next 10 bases are >= 50 % GC
        chunk = seq[i : i + 10]
        return seq[i] in "GC" and sum(ch in "GC" for ch in chunk) * 2 >= len(chunk)

    def right_ok(j: int) -> bool:  # base j-1 is G/C and the previous 10 bases are >= 50 % GC
        chunk = seq[max(0, j - 10) : j]
        return seq[j - 1] in "GC" and sum(ch in "GC" for ch in chunk) * 2 >= len(chunk)

    for start, end in regions:
        a, b = start, end
        # the 200 bp window over-extends the edges: trim them back to GC-rich ends
        while b - a > W and not left_ok(a):
            a += 1
        while b - a > W and not right_ok(b):
            b -= 1
        trimmed = stats(a, b)
        def passes(r: Dict[str, Any]) -> bool:
            return r["length"] >= ISLAND_MIN_LEN and r["gc_pct"] >= ISLAND_MIN_GC and r["obs_exp"] is not None and r["obs_exp"] >= ISLAND_MIN_OE

        if passes(trimmed):  # a region that only qualifies thanks to its weak flanks is not an island
            result["islands"].append(trimmed)
    return result


def dinucleotides(seq: str) -> Dict[str, Any]:
    acgt = [c for c in seq if c in "ACGT"]
    n = len(acgt)
    if n < 2:
        return {"cells": []}
    single = Counter(acgt)
    pairs = Counter(a + b for a, b in zip(seq, seq[1:]) if a in "ACGT" and b in "ACGT")
    pair_total = sum(pairs.values()) or 1
    cells = []
    for x in "ACGT":
        for y in "ACGT":
            obs = pairs.get(x + y, 0)
            fx, fy = single[x] / n, single[y] / n
            cells.append(
                {
                    "pair": x + y,
                    "count": obs,
                    "ratio": _ratio(obs / pair_total, fx * fy),  # observed / expected
                }
            )
    return {"cells": cells}


def codon_usage(seq: str) -> List[Dict[str, Any]]:
    codons = [seq[i : i + 3] for i in range(0, len(seq) - 2, 3)]
    counts = Counter(c for c in codons if set(c) <= set("ACGT"))
    total = sum(counts.values()) or 1
    return [
        {"codon": c, "aa": str(Seq(c).translate()), "count": k, "per_thousand": k / total * 1000}
        for c, k in sorted(counts.items(), key=lambda x: (-x[1], x[0]))
    ]
