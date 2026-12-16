# -*- coding: utf-8 -*-
"""Tree-based regression for the trained yield models (ml.py), in numpy only (no scikit-learn on the farm server):

  * regression tree   - CART: each split is the feature and threshold with the largest drop in squared error
  * random forest     - trees on bootstrap samples, a random third of the inputs tried at each split, predictions averaged
  * gradient boosting - shallow trees fitted in turn to what the trees before them left unexplained, each shrunk by a
                        learning rate, on a random 80 % of the rows (stochastic gradient boosting, squared loss)

The settings are fixed (below), not tuned on the held-out seasons, so the leave-one-season-out scores stay honest.
A tree is kept as flat lists: for node i, feature[i] (-1 for a leaf), threshold[i], left[i], right[i] and value[i];
a row goes left when x[feature] <= threshold.
"""
import numpy as np

FOREST = {"trees": 120, "max_depth": 8, "min_leaf": 4, "max_features": 1.0 / 3, "seed": 17}
BOOSTING = {"rounds": 250, "learning_rate": 0.05, "max_depth": 3, "min_leaf": 5, "subsample": 0.8, "seed": 29}


def _best_split(X, y, features, min_leaf):
    """(feature, threshold, gain) of the best split of these rows, or None"""
    n = len(y)
    total = y.sum()
    base = (y * y).sum() - total * total / n
    best = None
    for f in features:
        order = np.argsort(X[:, f], kind="mergesort")
        xs, ys = X[order, f], y[order]
        csum = np.cumsum(ys)[:-1]
        k = np.arange(1, n)
        left_sse = -csum * csum / k
        right_sse = -(total - csum) ** 2 / (n - k)
        gain = base - ((y * y).sum() + left_sse + right_sse)
        ok = (xs[1:] > xs[:-1]) & (k >= min_leaf) & (n - k >= min_leaf)
        if not ok.any():
            continue
        gain = np.where(ok, gain, -np.inf)
        i = int(np.argmax(gain))
        if best is None or gain[i] > best[2]:
            best = (int(f), float((xs[i] + xs[i + 1]) / 2.0), float(gain[i]))
    return best if best and best[2] > 1e-12 else None


def fit_tree(X, y, max_depth, min_leaf, max_features=None, rng=None):
    t = {"feature": [], "threshold": [], "left": [], "right": [], "value": []}
    p = X.shape[1]
    m = p if not max_features else max(1, int(round(p * max_features)))

    def node(idx, depth):
        i = len(t["feature"])
        for k, v in (("feature", -1), ("threshold", 0.0), ("left", -1), ("right", -1), ("value", float(y[idx].mean()))):
            t[k].append(v)
        if depth >= max_depth or len(idx) < 2 * min_leaf:
            return i
        feats = np.arange(p) if m >= p else rng.choice(p, m, replace=False)
        s = _best_split(X[idx], y[idx], feats, min_leaf)
        if s is None:
            return i
        f, thr, _ = s
        go_left = X[idx, f] <= thr
        t["feature"][i], t["threshold"][i] = f, thr
        t["left"][i] = node(idx[go_left], depth + 1)
        t["right"][i] = node(idx[~go_left], depth + 1)
        return i

    node(np.arange(len(y)), 0)
    return t


def predict_tree(t, X):
    out = np.empty(X.shape[0])
    feat, thr, left, right, val = t["feature"], t["threshold"], t["left"], t["right"], t["value"]
    for r in range(X.shape[0]):
        i = 0
        while feat[i] >= 0:
            i = left[i] if X[r, feat[i]] <= thr[i] else right[i]
        out[r] = val[i]
    return out


def fit_forest(X, y, cfg=FOREST):
    rng = np.random.RandomState(cfg["seed"])
    trees = []
    for _ in range(cfg["trees"]):
        idx = rng.randint(0, len(y), len(y))
        trees.append(fit_tree(X[idx], y[idx], cfg["max_depth"], cfg["min_leaf"], cfg["max_features"], rng))
    return {"kind": "forest", "trees": trees, "config": dict(cfg)}


def predict_forest(m, X):
    return np.mean([predict_tree(t, X) for t in m["trees"]], axis=0)


def fit_boosting(X, y, cfg=BOOSTING):
    rng = np.random.RandomState(cfg["seed"])
    base = float(y.mean())
    pred = np.full(len(y), base)
    trees = []
    n_sub = max(2 * cfg["min_leaf"], int(round(len(y) * cfg["subsample"])))
    for _ in range(cfg["rounds"]):
        idx = rng.choice(len(y), n_sub, replace=False)
        t = fit_tree(X[idx], (y - pred)[idx], cfg["max_depth"], cfg["min_leaf"], None, rng)
        t["value"] = [v * cfg["learning_rate"] for v in t["value"]]
        pred += predict_tree(t, X)
        trees.append(t)
    return {"kind": "boosting", "base": base, "trees": trees, "config": dict(cfg)}


def predict_boosting(m, X):
    out = np.full(X.shape[0], m["base"])
    for t in m["trees"]:
        out += predict_tree(t, X)
    return out


def export(m):
    """the model as JSON: settings and the flat node lists of every tree (thresholds and values rounded)"""
    def tree(t):
        return {"feature": t["feature"], "threshold": [round(v, 5) for v in t["threshold"]], "left": t["left"],
                "right": t["right"], "value": [round(v, 6) for v in t["value"]]}
    out = {"kind": m["kind"], "config": m["config"], "trees": [tree(t) for t in m["trees"]]}
    if "base" in m:
        out["base"] = round(m["base"], 6)
    return out

