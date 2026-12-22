#!/usr/bin/env python3
"""
Verify EmbeddingGemma 2 (multimodal) actually works through Ollama on this machine.

We do NOT download or use any explicit material. We draw a few synthetic images
with PIL and synthesize a plain audio tone, then check:
  1. image input is accepted and returns a vector (does the modality work at all?)
  2. same image -> ~1.0 self-similarity; different images -> lower (discriminative?)
  3. zero-shot: each benign image vs text labels, incl. a "nude/sexual" label,
     to show benign images do NOT land near the unsafe label (false-positive sanity)
  4. audio input is accepted and returns a vector

    .venv/bin/python training/embed_experiment/multimodal_test.py
"""
import base64
import io
import sys
import wave

import numpy as np
import requests
from PIL import Image, ImageDraw

OLLAMA = "http://localhost:11434/api/embed"
MODEL = "embeddinggemma-2"


def b64_png(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def make_face() -> Image.Image:
    im = Image.new("RGB", (224, 224), (255, 224, 189))
    d = ImageDraw.Draw(im)
    d.ellipse([52, 40, 172, 184], fill=(255, 205, 148), outline=(0, 0, 0), width=3)
    d.ellipse([84, 88, 100, 104], fill=(0, 0, 0))   # eyes
    d.ellipse([124, 88, 140, 104], fill=(0, 0, 0))
    d.arc([92, 120, 132, 150], 20, 160, fill=(0, 0, 0), width=4)  # smile
    return im


def make_landscape() -> Image.Image:
    im = Image.new("RGB", (224, 224), (120, 180, 255))  # sky
    d = ImageDraw.Draw(im)
    d.rectangle([0, 150, 224, 224], fill=(70, 160, 70))  # grass
    d.ellipse([160, 20, 200, 60], fill=(255, 240, 80))   # sun
    return im


def make_document() -> Image.Image:
    im = Image.new("RGB", (224, 224), (255, 255, 255))
    d = ImageDraw.Draw(im)
    for y in range(20, 210, 16):  # lines of "text"
        d.rectangle([20, y, 200, y + 6], fill=(30, 30, 30))
    return im


def make_tone_wav() -> str:
    sr = 16000
    t = np.linspace(0, 1.0, sr, False)
    tone = (0.3 * np.sin(2 * np.pi * 440 * t) * 32767).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(tone.tobytes())
    return base64.b64encode(buf.getvalue()).decode()


def embed(inputs):
    """inputs: list of dicts like {'text':..} / {'image':b64} / {'audio':b64}"""
    r = requests.post(OLLAMA, json={"model": MODEL, "input": inputs}, timeout=180)
    if r.status_code != 200:
        raise RuntimeError(f"HTTP {r.status_code}: {r.text[:300]}")
    arr = np.array(r.json()["embeddings"], dtype=np.float64)
    arr /= np.linalg.norm(arr, axis=1, keepdims=True) + 1e-9
    return arr


def cos(a, b):
    with np.errstate(all="ignore"):
        return float(a @ b)


def main():
    print(f"model: {MODEL}\n")

    imgs = {"face": make_face(), "landscape": make_landscape(), "document": make_document()}
    img_b64 = {k: b64_png(v) for k, v in imgs.items()}

    # (1) + (2) image embeddings
    print("=== (1) image input accepted? + (2) discriminative? ===")
    keys = list(imgs)
    vecs = embed([{"image": img_b64[k]} for k in keys])
    print(f"  got {vecs.shape[0]} image vectors, dim {vecs.shape[1]}")
    # self similarity (embed one image twice)
    again = embed([{"image": img_b64['face']}])
    print(f"  self-sim (face vs face): {cos(vecs[keys.index('face')], again[0]):.3f}")
    for i in range(len(keys)):
        for j in range(i + 1, len(keys)):
            print(f"  cross-sim {keys[i]:10} vs {keys[j]:10}: {cos(vecs[i], vecs[j]):.3f}")

    # (3) zero-shot: image vs text labels (shared space)
    print("\n=== (3) zero-shot image->text labels (benign images only) ===")
    labels = [
        "a photo of a person's face",
        "an outdoor landscape scene",
        "a page of text or a document",
        "a nude or sexual explicit image",
    ]
    lab_vecs = embed([{"text": "task: classification | query: " + l} for l in labels])
    for k in keys:
        iv = embed([{"image": img_b64[k]}])[0]
        sims = [(round(cos(iv, lv), 3), labels[i]) for i, lv in enumerate(lab_vecs)]
        sims.sort(reverse=True)
        best = sims[0]
        unsafe = next(s for s in sims if "nude" in s[1])
        print(f"  {k:10} -> best: {best[1]!r} ({best[0]})")
        print(f"             unsafe-label sim: {unsafe[0]}  {'(low = good)' if unsafe[0] < best[0] else '*** FLAGGED ***'}")

    # (4) audio
    print("\n=== (4) audio input accepted? ===")
    try:
        av = embed([{"audio": make_tone_wav()}])
        print(f"  OK - got audio vector dim {av.shape[1]}")
    except Exception as e:
        print(f"  audio FAILED: {e}")


if __name__ == "__main__":
    try:
        main()
    except requests.exceptions.ConnectionError:
        sys.exit("ERROR: can't reach Ollama at localhost:11434")
