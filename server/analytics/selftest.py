# -*- coding: utf-8 -*-
"""Smoke test for all analytics commands:  python selftest.py"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from models import COMMANDS  # noqa: E402
from mathlib import simplex  # noqa: E402

x, obj = simplex([3, 5], [[1, 0], [0, 2], [3, 2]], [4, 12, 18])
assert abs(obj - 36) < 1e-6 and abs(x[0] - 2) < 1e-6 and abs(x[1] - 6) < 1e-6, (x, obj)

cv = {"id": 1, "base_temp": 10, "phyllochron": 80, "max_leaves": 14, "max_tillers": 22, "maturity_days": 120}
temps = [18 + 3 * math.sin(i / 5.0) for i in range(80)]
surveys = []
g = 0
for i, t in enumerate(temps):
    g += max(0, t - 10)
    if i % 5 == 4:
        surveys.append({"das": i + 1, "leaf": min(14, g / 80), "tiller": 22 / (1 + math.exp(-0.09 * (i + 1 - 35)))})
field = {"field_id": 1, "soil_no": "F-01", "cultivar": cv, "das_today": 80, "past_temps": temps, "surveys": surveys}
r = COMMANDS["growth_forecast"]({"fields": [field], "future_temps": [15] * 30, "horizon": 30})
assert len(r["fields"][0]["series"]) == 30
print("growth", r["fields"][0]["params"])
print("reach", COMMANDS["reach_date"]({"fields": [field], "target": 13.9, "kind": "leaf", "future_temps": [15] * 30})["reached_day"])

norm = {"labor_manual": 25, "labor_mech": 3, "machine_h": 5, "equipment_type": "Rice transplanter",
        "material": "Trays", "material_per_ha": 220, "material_unit": "pcs", "material_price": 0.3}
tasks = [{"crop": "rice", "process": "Transplanting", "planned_qty": 40, "norm": norm},
         {"crop": "rice", "process": "Transplanting", "planned_qty": 30, "norm": norm}]
r = COMMANDS["optimize_plan"]({"tasks": tasks, "equipment_capacity": {"Rice transplanter": 200}, "prices": {"labor_md": 12, "machine_h": 25},
                                "revenue_per_ha": {"rice": 9990.0, "wheat": 5720.0}, "yield_per_ha": {"rice": 7.4, "wheat": 5.2}, "process_count": {"rice": 11, "wheat": 10}})
print("optimize", [(v["name"], v["mech_ratio"], v["efficiency"]) for v in r["variants"]])

r = COMMANDS["allocate"]({"units": [{"id": 1, "name": "A", "available": 30, "required": 10},
                                    {"id": 2, "name": "B", "available": 5, "required": 25}]})
print("allocate", r["transfers"])

rnd = random.Random(1)
hist = []
for _ in range(120):
    h = {"n_applied": rnd.uniform(80, 200), "avg_temp": rnd.uniform(19, 25), "rainfall": rnd.uniform(500, 1200),
         "max_tillers": rnd.uniform(16, 26), "spad": rnd.uniform(32, 45), "grade": rnd.randint(1, 5),
         "potential_yield": 7.5}
    h["yield_t_ha"] = 7.5 * (1 - 0.06 * (h["grade"] - 1)) * (1 - ((h["n_applied"] - 150) / 300.0) ** 2)
    hist.append(h)
cur = dict(hist[0])
cur["field_id"] = 1
r = COMMANDS["yield_bpnn"]({"history": hist, "current": [cur], "epochs": 60})
print("bpnn rmse", r["rmse"], "pred", r["predictions"][0]["yield_t_ha"], "true", round(hist[0]["yield_t_ha"], 3))

fl = [{"field_id": i, "soil_no": "F-%02d" % i, "grade": rnd.randint(1, 5), "water_holding_capacity": rnd.uniform(100, 220),
       "organic_matter": rnd.uniform(1.2, 3.4), "ph": rnd.uniform(5.5, 7.3)} for i in range(1, 20)]
for f in fl:
    f["mean_yield_index"] = 1 - 0.06 * f["grade"] + 0.05 * f["organic_matter"] + rnd.uniform(-0.02, 0.02)
r = COMMANDS["fertility"]({"fields": fl})
print("pls vip", r["vip"], "rmse", r["rmse"])

grid = [{"field_id": rr * 4 + c + 1, "soil_no": "F", "row": rr, "col": c, "crop": "rice", "area_ha": 3} for rr in range(3) for c in range(4)]
r = COMMANDS["pest_spread"]({"fields": grid, "days": 21, "temps": [25] * 21, "infestations": [
    {"field_id": 1, "pest_name": "Rice blast", "category": "disease", "individuals": 200, "growth_rate": 0.18,
     "spread_prob": 0.12, "optimum_temp": 25}]})
print("pest", r["daily"][-1])

# value_per_t: the variety's seed price x seed recovery (rice 1350 x 0.85, wheat 1100 x 0.86)
r = COMMANDS["scenario_yield"]({"plan": {"mech_ratio": 0.6, "cost": 50000}, "fields": [
    {"id": 1, "crop": "rice", "potential_yield": 7.5, "grade": 2, "area_ha": 3, "value_per_t": 1147.5},
    {"id": 2, "crop": "wheat", "potential_yield": 5.2, "grade": 3, "area_ha": 3, "value_per_t": 946.0}]})
print("scenario", r["yields"], r["profit"]["mean"])
try:
    COMMANDS["scenario_yield"]({"plan": {}, "fields": [{"id": 3, "crop": "rice", "potential_yield": 7, "grade": 1, "area_ha": 1}]})
    raise AssertionError("a field without a seed value must not be priced")
except ValueError as e:
    print("scenario without a seed value refused:", e)

r = COMMANDS["response"]({"fields": [field], "future_temps": [15] * 45, "measures": ["n_topdress", "pest_control"],
                          "stress": {"pest_loss": 0.05, "water_stress": 0.04}, "potential_yield": 7.2})
print("response", r["yield_base"], r["yield_measure"], r["series"][-1])
# tree models: a step function the trees must find; then the ONNX export read back by its own checker
import numpy as np  # noqa: E402
import trees  # noqa: E402
trng = np.random.RandomState(3)
TX = trng.uniform(0, 10, (200, 3))
Ty = np.where(TX[:, 0] > 5, 6.0, 4.0) + 0.3 * TX[:, 1]
tf = trees.fit_forest(TX, Ty)
tb = trees.fit_boosting(TX, Ty)
probe = np.array([[2.0, 1.0, 5.0], [8.0, 1.0, 5.0]])
pf, pb = trees.predict_forest(tf, probe), trees.predict_boosting(tb, probe)
print("trees forest", pf.round(2), "boosting", pb.round(2))
assert abs(pf[0] - 4.3) < 0.5 and abs(pf[1] - 6.3) < 0.5 and abs(pb[0] - 4.3) < 0.4 and abs(pb[1] - 6.3) < 0.4, "trees missed the step"
import ml  # noqa: E402
import onnx_export  # noqa: E402
mh = [dict(h, crop="rice" if i % 2 else "wheat", field_id=i % 12, year=2018 + i % 6, yield_t_ha=h["yield_t_ha"] + (0.3 if i % 2 == 0 else 0))
      for i, h in enumerate(hist)]
X, y = ml._matrix(mh)
fake = {"models": {"ridge": dict(zip(["mu", "sd", "w", "b"], [v.tolist() if hasattr(v, "tolist") else v for v in
                                                              [ml._ridge_fit(X, y, 1.0)[k] for k in ["mu", "sd", "w", "b"]]])),
                   "mlp": [ml._mlp_export(ml._mlp_fit(X, y, s, epochs=60)) for s in ml.SEEDS]}}
for which in ["mlp", "ridge"]:
    r = onnx_export.yield_onnx({"params": fake, "which": which, "check_rows": X[:40].tolist()})
    print("onnx", which, r["bytes"], "bytes, operators", r["check"]["operators"], "max diff", r["check"]["max_abs_diff"])
    assert r["check"]["max_abs_diff"] < 1e-3, "the ONNX file does not reproduce the model"
print("ALL OK")
