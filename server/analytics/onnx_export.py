# -*- coding: utf-8 -*-
"""ONNX export of the trained yield models (roadmap R6), so other inference tools can run them.

export(params, which) turns the stored parameters of a yield_ml run (model_params) into an ONNX file:
  * mlp   - the ensemble of 3 neural networks, with the input scaling and the output scaling inside the graph
  * ridge - the ridge regression, scaling inside the graph
Input "features": float32 [n, 8] in the order of ml.FEATURES (wheat = 1 for wheat, 0 for rice); output "yield_t_ha": [n, 1].
The file is made by torch.onnx (part of PyTorch, no extra package). Tree models are not exported: ONNX keeps tree
ensembles in the ai.onnx.ml domain, which torch.onnx does not write, and there is no ONNX runtime on the farm server to
check such a file; their parameters are in the JSON of the run.

check(data, params, which, X) reads the file back with the small evaluator below (protobuf decoding and the operators
the export uses) and compares its predictions with the stored model's; the largest difference is reported.
"""
import base64
import hashlib
import io
import struct

import numpy as np

import ml

OPSET = 13


def _torch_model(params, which):
    import torch

    class Scaled(torch.nn.Module):
        def __init__(self, net, mu, sd, ym, ys):
            super().__init__()
            self.net = net
            self.register_buffer("mu", torch.tensor(mu, dtype=torch.float32))
            self.register_buffer("sd", torch.tensor(sd, dtype=torch.float32))
            self.ym, self.ys = float(ym), float(ys)

        def forward(self, x):
            return self.net((x - self.mu) / self.sd) * self.ys + self.ym

    class Mean(torch.nn.Module):
        def __init__(self, parts):
            super().__init__()
            self.parts = torch.nn.ModuleList(parts)

        def forward(self, x):
            out = self.parts[0](x)
            for p in self.parts[1:]:
                out = out + p(x)
            return out / float(len(self.parts))

    m = params["models"]
    if which == "ridge":
        r = m["ridge"]
        lin = torch.nn.Linear(len(r["w"]), 1)
        with torch.no_grad():
            lin.weight.copy_(torch.tensor([r["w"]], dtype=torch.float32))
            lin.bias.copy_(torch.tensor([r["b"]], dtype=torch.float32))
        return Scaled(lin, r["mu"], r["sd"], 0.0, 1.0)
    if which == "mlp":
        parts = []
        for e in m["mlp"]:
            dims = e["layers"]
            net = torch.nn.Sequential(torch.nn.Linear(dims[0][1], dims[0][0]), torch.nn.Tanh(), torch.nn.Linear(dims[1][1], dims[1][0]),
                                      torch.nn.Tanh(), torch.nn.Linear(dims[2][1], dims[2][0]))
            net.load_state_dict({k: torch.tensor(v, dtype=torch.float32) for k, v in e["state"].items()})
            parts.append(Scaled(net, e["mu"], e["sd"], e["y_mean"], e["y_std"]))
        return Mean(parts)
    raise ValueError("ONNX export: only the mlp and ridge models (tree models stay in JSON)")


def export(params, which):
    import torch
    model = _torch_model(params, which).eval()
    buf = io.BytesIO()
    with torch.no_grad():
        torch.onnx.export(model, torch.zeros(1, len(ml.FEATURES)), buf, input_names=["features"], output_names=["yield_t_ha"],
                          dynamic_axes={"features": {0: "n"}, "yield_t_ha": {0: "n"}}, opset_version=OPSET, do_constant_folding=True)
    return buf.getvalue()


def stored_predict(params, which, X):
    """the model's prediction from the stored parameters, the way ml.py computes it"""
    m = params["models"]
    if which == "ridge":
        r = m["ridge"]
        return ((X - np.array(r["mu"])) / np.array(r["sd"])).dot(np.array(r["w"])) + r["b"]
    outs = []
    for e in m["mlp"]:
        z = (X - np.array(e["mu"])) / np.array(e["sd"])
        s = e["state"]
        h = np.tanh(z.dot(np.array(s["0.weight"]).T) + np.array(s["0.bias"]))
        h = np.tanh(h.dot(np.array(s["2.weight"]).T) + np.array(s["2.bias"]))
        o = h.dot(np.array(s["4.weight"]).T) + np.array(s["4.bias"])
        outs.append(o.ravel() * e["y_std"] + e["y_mean"])
    return np.mean(outs, axis=0)


# ------------------------------------------------------------------------------------------------ reading ONNX back
def _varint(b, i):
    out, shift = 0, 0
    while True:
        c = b[i]
        i += 1
        out |= (c & 0x7F) << shift
        if c < 0x80:
            return out, i
        shift += 7


def _fields(b):
    """protobuf wire format: (field number, wire type, value) of one message"""
    i, out = 0, []
    while i < len(b):
        key, i = _varint(b, i)
        f, w = key >> 3, key & 7
        if w == 0:
            v, i = _varint(b, i)
        elif w == 1:
            v = b[i:i + 8]
            i += 8
        elif w == 2:
            n, i = _varint(b, i)
            v = b[i:i + n]
            i += n
        elif w == 5:
            v = b[i:i + 4]
            i += 4
        else:
            raise ValueError("unsupported protobuf wire type %d" % w)
        out.append((f, w, v))
    return out


def _ints(fields, num):
    vals = []
    for f, w, v in fields:
        if f != num:
            continue
        if w == 0:
            vals.append(v - (1 << 64) if v >= 1 << 63 else v)
        else:  # packed
            j = 0
            while j < len(v):
                x, j = _varint(v, j)
                vals.append(x - (1 << 64) if x >= 1 << 63 else x)
    return vals


def _tensor(b):
    fs = _fields(b)
    dims = _ints(fs, 1)
    dtype = ([v for f, w, v in fs if f == 2] or [1])[0]
    raw = b"".join(v for f, w, v in fs if f == 9)
    if dtype == 1:  # float
        data = np.frombuffer(raw, dtype="<f4") if raw else np.array([struct.unpack("<f", v)[0] for f, w, v in fs if f == 4 and w == 5] +
                                                                     [x for f, w, v in fs if f == 4 and w == 2 for x in np.frombuffer(v, "<f4")], dtype="<f4")
    elif dtype == 7:  # int64
        data = np.frombuffer(raw, dtype="<i8") if raw else np.array(_ints(fs, 7), dtype="<i8")
    else:
        raise ValueError("unsupported tensor type %d" % dtype)
    name = ([v.decode() for f, w, v in fs if f == 8] or [""])[0]
    return name, data.reshape(dims) if dims else data.reshape(())


def read(onnx_bytes):
    model = _fields(onnx_bytes)
    graph = [v for f, w, v in model if f == 7][0]
    g = _fields(graph)
    init = dict(_tensor(v) for f, w, v in g if f == 5)
    nodes = []
    for f, w, v in g:
        if f != 1:
            continue
        n = _fields(v)
        attrs = {}
        for af, aw, av in n:
            if af != 5:
                continue
            a = _fields(av)
            name = [x.decode() for k, _, x in a if k == 1][0]
            vals = {k: x for k, _, x in a}
            if 5 in vals:
                attrs[name] = _tensor(vals[5])[1]
            elif 2 in vals:
                attrs[name] = struct.unpack("<f", vals[2])[0]
            elif 3 in vals:
                attrs[name] = _ints(a, 3)[0]
            elif 8 in vals:
                attrs[name] = _ints(a, 8)
        nodes.append({"op": [x.decode() for k, _, x in n if k == 4][0], "in": [x.decode() for k, _, x in n if k == 1],
                      "out": [x.decode() for k, _, x in n if k == 2], "attrs": attrs})
    inputs = [_fields(v) for f, w, v in g if f == 11]
    outputs = [_fields(v) for f, w, v in g if f == 12]
    name = lambda fs: [x.decode() for k, _, x in fs if k == 1][0]  # noqa: E731
    opset = [_ints(_fields(v), 2)[0] for f, w, v in model if f == 8]
    return {"init": init, "nodes": nodes, "inputs": [name(x) for x in inputs if name(x) not in init],
            "outputs": [name(x) for x in outputs], "opset": opset}


def run(g, x):
    """evaluates the graph for one input array (the operators of the export only)"""
    env = dict(g["init"])
    env[g["inputs"][0]] = x.astype(np.float32)
    for n in g["nodes"]:
        a = [env[i] if i else None for i in n["in"]]
        op, at = n["op"], n["attrs"]
        if op == "Constant":
            r = at["value"]
        elif op == "Sub":
            r = a[0] - a[1]
        elif op == "Div":
            r = a[0] / a[1]
        elif op == "Add":
            r = a[0] + a[1]
        elif op == "Mul":
            r = a[0] * a[1]
        elif op == "Tanh":
            r = np.tanh(a[0])
        elif op == "MatMul":
            r = a[0].dot(a[1])
        elif op == "Gemm":
            A = a[0].T if at.get("transA") else a[0]
            B = a[1].T if at.get("transB") else a[1]
            r = at.get("alpha", 1.0) * A.dot(B) + (at.get("beta", 1.0) * a[2] if len(a) > 2 and a[2] is not None else 0)
        elif op == "Identity":
            r = a[0]
        else:
            raise ValueError("operator not in the checker: " + op)
        env[n["out"][0]] = np.asarray(r, dtype=np.float32)
    return env[g["outputs"][0]]


def yield_onnx(data):
    """{params: a yield_ml run, which: 'mlp' | 'ridge', check_rows: [[8 inputs], ...]} -> the file and its check"""
    params, which = data["params"], data.get("which", "mlp")
    b = export(params, which)
    X = np.array(data.get("check_rows") or [], dtype=float).reshape(-1, len(ml.FEATURES))
    check = None
    if len(X):
        g = read(b)
        got = run(g, X).ravel()
        want = stored_predict(params, which, X)
        check = {"rows": int(len(X)), "max_abs_diff": float(np.abs(got - want).max()), "operators": sorted(set(n["op"] for n in g["nodes"])),
                 "opset": g["opset"], "input": g["inputs"], "output": g["outputs"]}
    return {"which": which, "bytes": len(b), "sha256": hashlib.sha256(b).hexdigest(), "onnx_base64": base64.b64encode(b).decode(),
            "features": ml.FEATURES, "opset": OPSET, "check": check}
