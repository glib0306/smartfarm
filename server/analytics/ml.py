# -*- coding: utf-8 -*-
"""Trained yield models (CPS model analysis): learned from the recorded seasons in yield_history.

Five models predict a season's yield (t/ha) from its records (crop, nitrogen applied, mean temperature, rainfall,
maximum tillers, SPAD, land grade, the variety's potential yield):
  * baseline     - the field's mean yield in the training seasons (the crop mean for a field without one)
  * ridge        - linear regression with an L2 penalty, the penalty chosen by cross-validation inside the training data
  * mlp          - a small neural network (PyTorch, 2 hidden layers), an average of 3 networks with different seeds
  * forest       - a random forest of regression trees (trees.py, numpy)
  * boosting     - gradient-boosted regression trees (trees.py, numpy)

Validation is leave-one-season-out: each season in turn is held out, the models are trained on the other seasons and
predict the held-out one, so every score is on data the model has not seen. Input importance is the increase of the
held-out RMSE when one input is shuffled (permutation importance). The final models are trained on all seasons.
"""
import math
import random

import numpy as np

import trees

FEATURES = ["wheat", "n_applied", "avg_temp", "rainfall", "max_tillers", "spad", "grade", "potential_yield"]
LABELS = {"wheat": "Crop (wheat vs rice)", "n_applied": "Nitrogen applied (kg/ha)", "avg_temp": "Season mean temperature (°C)",
          "rainfall": "Season rainfall (mm)", "max_tillers": "Maximum tillers", "spad": "SPAD (leaf greenness)",
          "grade": "Land grade", "potential_yield": "Variety potential yield (t/ha)"}
SEEDS = [11, 23, 37]
MODELS = ["baseline", "ridge", "mlp", "forest", "boosting"]


def _matrix(rows):
    X = np.array([[1.0 if r["crop"] == "wheat" else 0.0] + [float(r[k]) for k in FEATURES[1:]] for r in rows], dtype=float)
    y = np.array([float(r["yield_t_ha"]) for r in rows], dtype=float)
    return X, y


def _scaler(X):
    mu = X.mean(axis=0)
    sd = X.std(axis=0)
    sd[sd < 1e-9] = 1.0
    return mu, sd


# ------------------------------------------------------------------------------------------------ ridge regression
def _ridge_fit(X, y, lam):
    mu, sd = _scaler(X)
    Z = (X - mu) / sd
    ym = y.mean()
    A = Z.T.dot(Z) + lam * np.eye(Z.shape[1])
    w = np.linalg.solve(A, Z.T.dot(y - ym))
    return {"mu": mu, "sd": sd, "w": w, "b": ym, "lam": lam}


def _ridge_predict(m, X):
    return ((X - m["mu"]) / m["sd"]).dot(m["w"]) + m["b"]


def _ridge_select(X, y, groups):
    """the penalty with the lowest leave-one-group-out RMSE inside the training data"""
    best = None
    for lam in [0.01, 0.1, 1.0, 3.0, 10.0, 30.0]:
        err = []
        for g in sorted(set(groups)):
            tr = groups != g
            m = _ridge_fit(X[tr], y[tr], lam)
            err.extend((_ridge_predict(m, X[~tr]) - y[~tr]).tolist())
        rmse = math.sqrt(sum(e * e for e in err) / len(err))
        if best is None or rmse < best[1]:
            best = (lam, rmse)
    return _ridge_fit(X, y, best[0])


# ------------------------------------------------------------------------------------------------ neural network
def _mlp_fit(X, y, seed, epochs=500):
    import torch
    torch.manual_seed(seed)
    random.seed(seed)
    mu, sd = _scaler(X)
    ym, ys = float(y.mean()), float(y.std() or 1.0)
    Xt = torch.tensor((X - mu) / sd, dtype=torch.float32)
    yt = torch.tensor(((y - ym) / ys).reshape(-1, 1), dtype=torch.float32)
    net = torch.nn.Sequential(torch.nn.Linear(X.shape[1], 16), torch.nn.Tanh(), torch.nn.Linear(16, 8), torch.nn.Tanh(),
                              torch.nn.Linear(8, 1))
    opt = torch.optim.Adam(net.parameters(), lr=0.01, weight_decay=1e-3)
    loss_fn = torch.nn.MSELoss()
    losses = []
    for ep in range(epochs):
        opt.zero_grad()
        loss = loss_fn(net(Xt), yt)
        loss.backward()
        opt.step()
        if ep % 25 == 0 or ep == epochs - 1:
            losses.append(round(float(loss.item()), 5))
    return {"net": net, "mu": mu, "sd": sd, "ym": ym, "ys": ys, "loss": losses}


def _mlp_predict(m, X):
    import torch
    with torch.no_grad():
        out = m["net"](torch.tensor((X - m["mu"]) / m["sd"], dtype=torch.float32)).numpy().ravel()
    return out * m["ys"] + m["ym"]


def _mlp_ensemble(X, y):
    return [_mlp_fit(X, y, s) for s in SEEDS]


def _ens_predict(ms, X):
    return np.mean([_mlp_predict(m, X) for m in ms], axis=0)


def _mlp_export(m):
    sd = m["net"].state_dict()
    return {"layers": [[int(v) for v in sd[k].shape] for k in sd if k.endswith("weight")],
            "state": {k: sd[k].numpy().round(6).tolist() for k in sd}, "mu": m["mu"].round(6).tolist(), "sd": m["sd"].round(6).tolist(),
            "y_mean": round(m["ym"], 6), "y_std": round(m["ys"], 6)}


# ------------------------------------------------------------------------------------------------ baseline
def _baseline_predict(train_rows, test_rows):
    by_field, by_crop = {}, {}
    for r in train_rows:
        by_field.setdefault(r["field_id"], []).append(float(r["yield_t_ha"]))
        by_crop.setdefault(r["crop"], []).append(float(r["yield_t_ha"]))
    out = []
    for r in test_rows:
        v = by_field.get(r["field_id"]) or by_crop.get(r["crop"])
        out.append(sum(v) / len(v))
    return np.array(out)


# ------------------------------------------------------------------------------------------------ intervals and drift
def _intervals(res, years, level=0.8):
    """Prediction interval from the held-out (leave-one-season-out) residuals, engine reference F36 / F38: the 10 % and
    90 % residual quantiles. Coverage is honest: each season is judged with the quantiles of the other seasons only."""
    a = (1 - level) / 2
    inside, widths = [], []
    for yr in sorted(set(years.tolist())):
        te = years == yr
        lo, hi = np.quantile(res[~te], [a, 1 - a])
        inside.extend(((res[te] >= lo) & (res[te] <= hi)).tolist())
        widths.append(hi - lo)
    lo, hi = np.quantile(res, [a, 1 - a])
    return {"level": level, "low": round(float(lo), 3), "high": round(float(hi), 3), "coverage": round(float(np.mean(inside)), 3),
            "mean_width": round(float(np.mean(widths)), 3)}


def _psi(ref, cur, bins=10):
    """Population stability index of the current sample against the reference (Eagle reference section 15). Bins from the
    reference quantiles, at most one per 10 current values (a small season cannot fill 10 bins), with additive (+0.5)
    smoothing of empty bins (declared smoothing). Returns (psi, noise): noise = (k - 1)(1/n + 1/N) is the value expected
    from sampling alone, so a shift is judged on psi - noise."""
    ref, cur = np.asarray(ref, float), np.asarray(cur, float)
    bins = max(2, min(bins, len(cur) // 10))
    if len(ref) < bins or len(cur) < 5 or np.all(ref == ref[0]):
        return None, None
    edges = np.unique(np.quantile(ref, np.linspace(0, 1, bins + 1)[1:-1]))
    k = len(edges) + 1
    p = (np.bincount(np.searchsorted(edges, ref, side="left"), minlength=k) + 0.5) / (len(ref) + 0.5 * k)
    q = (np.bincount(np.searchsorted(edges, cur, side="left"), minlength=k) + 0.5) / (len(cur) + 0.5 * k)
    return round(float(np.sum((q - p) * np.log(q / p))), 4), round((k - 1) * (1.0 / len(cur) + 1.0 / len(ref)), 4)


def _drift(X, years):
    last = max(years.tolist())
    out = []
    for j, k in enumerate(FEATURES):
        v, noise = _psi(X[years != last, j], X[years == last, j])
        x = None if v is None else v - noise
        out.append({"key": k, "label": LABELS[k], "psi": v, "noise": noise,
                    "level": None if v is None else ("stable" if x < 0.1 else "moderate shift" if x < 0.25 else "major shift")})
    return {"season": int(last), "against": "earlier seasons", "features": out,
            "note": "PSI minus its sampling noise: < 0.1 stable, 0.1-0.25 moderate shift, above major shift; drift calls for review, not automatic retraining"}


# ------------------------------------------------------------------------------------------------ scores
def _scores(pred, y):
    e = pred - y
    n = len(y)
    ss_res = float((e ** 2).sum())
    ss_tot = float(((y - y.mean()) ** 2).sum())
    return {"n": n, "rmse": round(math.sqrt(ss_res / n), 3), "mae": round(float(np.abs(e).mean()), 3),
            "mape": round(float((np.abs(e) / y).mean() * 100), 2), "bias": round(float(e.mean()), 3),
            "r2": round(1 - ss_res / ss_tot, 3) if ss_tot > 0 else None}


def yield_ml(data):
    rows = data["history"]
    if len(rows) < 30:
        raise ValueError("Too few recorded seasons to train on: %d" % len(rows))
    X, y = _matrix(rows)
    years = np.array([int(r["year"]) for r in rows])
    if len(set(years.tolist())) < 3:
        raise ValueError("Leave-one-season-out needs at least 3 recorded seasons, found %d" % len(set(years.tolist())))
    crops = np.array([r["crop"] for r in rows])
    preds = {k: np.zeros(len(y)) for k in MODELS}
    perm = {k: [] for k in FEATURES}
    rng = np.random.RandomState(7)
    for yr in sorted(set(years.tolist())):
        te = years == yr
        tr = ~te
        train_rows = [r for r, t in zip(rows, tr) if t]
        test_rows = [r for r, t in zip(rows, te) if t]
        preds["baseline"][te] = _baseline_predict(train_rows, test_rows)
        rm = _ridge_select(X[tr], y[tr], years[tr])
        preds["ridge"][te] = _ridge_predict(rm, X[te])
        ens = _mlp_ensemble(X[tr], y[tr])
        p = _ens_predict(ens, X[te])
        preds["mlp"][te] = p
        preds["forest"][te] = trees.predict_forest(trees.fit_forest(X[tr], y[tr]), X[te])
        preds["boosting"][te] = trees.predict_boosting(trees.fit_boosting(X[tr], y[tr]), X[te])
        base_sq = float(((p - y[te]) ** 2).sum())
        for j, k in enumerate(FEATURES):
            Xp = X[te].copy()
            Xp[:, j] = Xp[rng.permutation(Xp.shape[0]), j]
            perm[k].append((float(((_ens_predict(ens, Xp) - y[te]) ** 2).sum()), base_sq, int(te.sum())))
    validation = {}
    for name, p in preds.items():
        v = _scores(p, y)
        v["crops"] = {c: _scores(p[crops == c], y[crops == c]) for c in sorted(set(crops.tolist()))}
        v["seasons"] = [dict(_scores(p[years == yr], y[years == yr]), year=int(yr)) for yr in sorted(set(years.tolist()))]
        v["interval"] = _intervals(y - p, years)
        validation[name] = v
    n = len(y)
    base_rmse = math.sqrt(float(((preds["mlp"] - y) ** 2).sum()) / n)
    importance = []
    for k in FEATURES:
        sq = sum(a for a, _, _ in perm[k])
        importance.append({"key": k, "label": LABELS[k], "rmse_increase": round(math.sqrt(sq / n) - base_rmse, 3)})
    importance.sort(key=lambda r: -r["rmse_increase"])
    # final models on all seasons
    ridge = _ridge_select(X, y, years)
    ens = _mlp_ensemble(X, y)
    forest = trees.fit_forest(X, y)
    boosting = trees.fit_boosting(X, y)
    coef = [{"key": k, "label": LABELS[k], "per_sd": round(float(w), 3)} for k, w in zip(FEATURES, ridge["w"])]
    coef.sort(key=lambda r: -abs(r["per_sd"]))
    sample = [{"field_id": r["field_id"], "year": int(r["year"]), "crop": r["crop"], "actual": float(r["yield_t_ha"]),
               "baseline": round(float(preds["baseline"][i]), 3), "ridge": round(float(preds["ridge"][i]), 3),
               "mlp": round(float(preds["mlp"][i]), 3), "forest": round(float(preds["forest"][i]), 3),
               "boosting": round(float(preds["boosting"][i]), 3)} for i, r in enumerate(rows)]
    best = min(MODELS, key=lambda k: validation[k]["rmse"])
    return {
        "features": [{"key": k, "label": LABELS[k]} for k in FEATURES], "samples": n,
        "seasons": sorted(set(int(v) for v in years.tolist())), "method": "leave-one-season-out",
        "validation": validation, "best": best, "importance": importance, "ridge_coefficients": coef,
        "ridge_lambda": ridge["lam"], "mlp_loss": ens[0]["loss"],
        "models": {"ridge": {"mu": ridge["mu"].round(6).tolist(), "sd": ridge["sd"].round(6).tolist(), "w": ridge["w"].round(6).tolist(),
                             "b": round(float(ridge["b"]), 6), "lambda": ridge["lam"]},
                   "mlp": [_mlp_export(m) for m in ens], "forest": trees.export(forest), "boosting": trees.export(boosting)},
        "settings": {"forest": trees.FOREST, "boosting": trees.BOOSTING, "mlp": {"hidden": [16, 8], "activation": "tanh", "epochs": 500,
                     "learning_rate": 0.01, "weight_decay": 0.001, "seeds": SEEDS}},
        "predictions": sample,
        "drift": _drift(X, years),
    }
