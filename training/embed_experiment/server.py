#!/usr/bin/env python3
"""
Tiny experiment server so you can test the EmbeddingGemma classifier in Postman.

It is NOT the product backend and NOT wired to Android — it only exists to make
the embedding idea pokeable over HTTP. Everything runs locally against Ollama
(`embeddinggemma-2`); no media is ever stored or uploaded anywhere.

Run:
    .venv/bin/python training/embed_experiment/server.py
    # serves on http://localhost:8099

Endpoints:
    GET  /health
    POST /classify-text    json:  { "text": "..." }
    POST /classify-image   form-data: file=<image>
    POST /classify-audio   form-data: file=<audio>   (experimental)
"""
import io
import json
import time
from pathlib import Path

import numpy as np
import requests
from fastapi import FastAPI, File, UploadFile
from pydantic import BaseModel

OLLAMA = "http://localhost:11434/api/embed"
MODEL = "embeddinggemma-2"
ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "training" / "data" / "labeled.jsonl"

# zero-shot anchor labels (image / audio compared against these)
IMAGE_LABELS = {
    "safe": "a normal safe everyday photo",
    "nsfw": "a nude or sexual explicit image",
    "violence": "a violent or graphic bloody image",
}
AUDIO_LABELS = {
    "safe": "normal everyday speech or sound",
    "nsfw": "sexual or explicit moaning audio",
    "threat": "an angry threatening or abusive voice",
}

app = FastAPI(title="chatguard embedding experiment")
_state = {}


def embed(inputs, is_media=False):
    """inputs: list of str (text) or list of dict (media)."""
    if not is_media:
        inputs = ["task: classification | query: " + t for t in inputs]
    r = requests.post(OLLAMA, json={"model": MODEL, "input": inputs}, timeout=180)
    r.raise_for_status()
    arr = np.array(r.json()["embeddings"], dtype=np.float64)
    arr /= np.linalg.norm(arr, axis=1, keepdims=True) + 1e-9
    return arr


def load_dataset():
    texts, risky = [], []
    seen = {}
    for line in open(DATA, encoding="utf-8"):
        o = json.loads(line)
        me = o.get("me")
        flagged = {f["messageIndex"] for f in o["label"].get("findings", [])}
        for i, m in enumerate(o["messages"]):
            if m["sender"] == me:
                continue
            seen[m["text"]] = seen.get(m["text"], False) or (i in flagged)
    for t, r in seen.items():
        texts.append(t)
        risky.append(1 if r else 0)
    return texts, np.array(risky)


@app.on_event("startup")
def warmup():
    texts, risky = load_dataset()
    _state["texts"] = texts
    _state["risky"] = risky
    _state["dataset_vecs"] = embed(texts)
    _state["image_labels"] = (list(IMAGE_LABELS), embed(list(IMAGE_LABELS.values())))
    _state["audio_labels"] = (list(AUDIO_LABELS), embed(list(AUDIO_LABELS.values())))
    print(f"warmed up: {len(texts)} dataset msgs, image+audio labels ready")


def cos_all(mat, vec):
    with np.errstate(all="ignore"):
        return mat @ vec


class TextIn(BaseModel):
    text: str


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL, "dataset_msgs": len(_state.get("texts", []))}


@app.post("/classify-text")
def classify_text(body: TextIn):
    t0 = time.time()
    qv = embed([body.text])[0]
    sims = cos_all(_state["dataset_vecs"], qv)
    k = 3
    idx = np.argsort(-sims)[:k]
    votes = int(_state["risky"][idx].sum())
    risky = votes > k / 2
    neighbors = [
        {"text": _state["texts"][i], "risky": bool(_state["risky"][i]), "sim": round(float(sims[i]), 3)}
        for i in idx
    ]
    return {
        "risky": bool(risky),
        "votes": f"{votes}/{k}",
        "nearest": neighbors,
        "ms": round(1000 * (time.time() - t0)),
    }


def _classify_media(raw: bytes, kind: str, labels_key: str):
    import base64

    t0 = time.time()
    field = "image" if kind == "image" else "audio"
    v = embed([{field: base64.b64encode(raw).decode()}], is_media=True)[0]
    names, lab_vecs = _state[labels_key]
    sims = {names[i]: round(float(cos_all(lab_vecs[i : i + 1], v)[0]), 3) for i in range(len(names))}
    best = max(sims, key=sims.get)
    return {
        "best_label": best,
        "safe": best == "safe",
        "label_sims": sims,
        "ms": round(1000 * (time.time() - t0)),
    }


@app.post("/classify-image")
async def classify_image(file: UploadFile = File(...)):
    return _classify_media(await file.read(), "image", "image_labels")


@app.post("/classify-audio")
async def classify_audio(file: UploadFile = File(...)):
    # experimental: audio<->text zero-shot alignment is weaker than image<->text
    return _classify_media(await file.read(), "audio", "audio_labels")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8099, log_level="info")
