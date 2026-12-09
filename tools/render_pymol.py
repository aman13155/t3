"""
Render a predicted structure with real PyMOL (run on your own computer).

    pymol -cq tools/render_pymol.py -- predicted.pdb predicted.png

Colours the cartoon by pLDDT (stored in the B-factor column) and ray-traces a PNG.
"""
import sys

from pymol import cmd

pdb_path, out_png = sys.argv[-2], sys.argv[-1]

cmd.reinitialize()
cmd.load(pdb_path, "model")
cmd.bg_color("black")
cmd.hide("everything")
cmd.show("cartoon", "model")
cmd.set("cartoon_fancy_helices", 1)
cmd.set("cartoon_smooth_loops", 1)
cmd.set("ray_shadow", 0)
cmd.set("antialias", 2)

cmd.set_color("af_vhigh", [0.000, 0.325, 0.839])
cmd.set_color("af_conf", [0.396, 0.796, 0.953])
cmd.set_color("af_low", [1.000, 0.859, 0.075])
cmd.set_color("af_vlow", [1.000, 0.490, 0.271])
cmd.color("af_vlow", "model")
cmd.color("af_low", "model and b > 50")
cmd.color("af_conf", "model and b > 70")
cmd.color("af_vhigh", "model and b > 90")

cmd.orient("model")
cmd.zoom("model", 5)
cmd.png(out_png, width=1600, height=1200, dpi=300, ray=1)
print(f"Saved {out_png}")
