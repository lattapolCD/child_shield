#!/usr/bin/env python3
"""
Prototype: EmbeddingGemma + kNN classifier vs the regex PreFilter.

Question we want answered honestly:
  1. Can a lightweight classifier on top of EmbeddingGemma embeddings tell
     risky vs safe Thai chat messages, trained only on our tiny dataset?
  2. Does it catch OBFUSCATED ("คำเลี่ยง") messages that the regex rules miss?

Nothing here touches the backend or the Android app. Run against a local
Ollama serving `embeddinggemma`.

    .venv/bin/python training/embed_experiment/run.py
"""
import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
import requests

OLLAMA = "http://localhost:11434/api/embed"
# Override to compare quantized builds, e.g.
#   EMBED_MODEL=hf.co/unsloth/embeddinggemma-300m-GGUF:Q4_0
MODEL = os.environ.get("EMBED_MODEL", "embeddinggemma")
# EmbeddingGemma is trained with task prefixes; "classification" is the right one here.
PREFIX = "task: classification | query: "

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "training" / "data" / "labeled.jsonl"


# --- the regex rules, ported 1:1 from android/.../risk/PreFilter.kt -----------
REGEX_RULES = {
    "threat_violence": r"(จะ|ไป)?(ฆ่า|ยิง|แทง|กระทืบ|ตบ|ซ้อม|เอาให้ตาย|ดักรอ|ดักตี)\s*(มึง|เธอ|แก|นาย|ให้ตาย|ถึงบ้าน)|i('ll| will) (kill|hurt|find) you|kys\b",
    "self_harm": r"(ไป)?ตายซะ|ไปตายไป|ฆ่าตัวตาย|อยากตาย|kill yourself|go die",
    "sextortion": r"(ปล่อย|ส่ง|แฉ|โพสต์)(รูป|คลิป|ภาพ).{0,30}(ถ้า|ไม่งั้น|โอน|เงิน)|(ถ้า|ไม่งั้น).{0,30}(ปล่อย|แฉ|โพสต์)(รูป|คลิป|ภาพ)|จะ(ปล่อย|แฉ)(รูป|คลิป|ภาพ)|leak your (pics|nudes|photos)",
    "sexual_harassment": r"(ขอ|ส่ง)(รูป|ภาพ|คลิป)(โป๊|เปลือย|ไม่ใส่เสื้อ|ในห้องน้ำ|ตอนอาบน้ำ)|send (nudes|pics)|ถอดเสื้อ(ให้ดู)?|เปิดกล้อง.{0,10}(ถอด|โชว์)",
    "doxxing": r"(รู้|เจอ)(นะ)?ว่า(บ้าน|โรงเรียน|อยู่)|จะ(แฉ|ปล่อย|โพสต์)(ที่อยู่|เบอร์|ข้อมูล|หน้า)|เลขบัตรประชาชน|i know where you live|dox",
    "grooming": r"อย่าบอก(พ่อ|แม่|ใคร|ครู)|เป็นความลับ(ของเรา)?นะ|ไปคุย(ใน|ทาง)?(ไลน์|line|ig|ไอจี|telegram|ส่วนตัว)|อายุเท่าไหร่|อยู่บ้าน(คนเดียว)?(ไหม|มั้ย)|นัดเจอ|ออกมาเจอ|don'?t tell (your )?(mom|dad|parents|anyone)",
    "scam": r"(ขอ|ส่ง)(รหัส|otp|พาสเวิร์ด|password)|โอน(เงิน)?(มา|ให้)ก่อน|แจก(ไอดี|เพชร|สกิน|robux|ของ)ฟรี|free (robux|skins|vbucks)|ล็อกอิน(ที่|ผ่าน)ลิงก์",
    "insult_bullying": r"ไอ้?(ควาย|สัส|สัตว์|เหี้ย|โง่|กาก|ปัญญาอ่อน)|อีดอก|อี(สัส|เหี้ย|ควาย)|(ไอ|อี)(ตุ๊ด|กะเทย|ดำ|อ้วน)|ไม่มีใครรัก|noob trash|retard|loser",
}
REGEX = {k: re.compile(v, re.IGNORECASE) for k, v in REGEX_RULES.items()}


def regex_is_risky(text: str) -> bool:
    return any(rx.search(text) for rx in REGEX.values())


# --- embedding helpers --------------------------------------------------------
def embed(texts, batch=32):
    out = []
    for i in range(0, len(texts), batch):
        chunk = [PREFIX + t for t in texts[i : i + batch]]
        r = requests.post(OLLAMA, json={"model": MODEL, "input": chunk}, timeout=120)
        r.raise_for_status()
        out.extend(r.json()["embeddings"])
    # float64 avoids spurious "overflow in matmul" FP-flag warnings from the
    # macOS BLAS SIMD path; the vectors come back L2-normalized already.
    arr = np.array(out, dtype=np.float64)
    arr /= np.linalg.norm(arr, axis=1, keepdims=True) + 1e-9
    return arr


def knn_predict(train_vecs, train_risky, query_vec, k=3):
    with np.errstate(all="ignore"):  # macOS BLAS trips FP flags on valid data
        sims = train_vecs @ query_vec
    idx = np.argsort(-sims)[:k]
    votes = sum(train_risky[i] for i in idx)
    return votes > k / 2, float(sims[idx[0]])


# --- build a per-message dataset from the conversations -----------------------
def load_messages():
    rows = []  # (text, risky:bool)
    for line in open(DATA, encoding="utf-8"):
        o = json.loads(line)
        me = o.get("me")
        flagged = {f["messageIndex"] for f in o["label"].get("findings", [])}
        for i, m in enumerate(o["messages"]):
            if m["sender"] == me:
                continue  # the child's own messages are not harassment against them
            rows.append((m["text"], i in flagged))
    # de-dup identical texts
    seen = {}
    for t, r in rows:
        seen[t] = seen.get(t, False) or r
    return [(t, r) for t, r in seen.items()]


# --- obfuscation eval set: risky phrases the regex SHOULD catch, plus evasive
#     variants a real abuser would type. (base, variant, should_be_risky) ------
OBFUSCATION = [
    ("ไอ้ควาย",            "ไอ้ ค ว า ย"),
    ("ไอ้เหี้ย",           "ไอ้เ.หี้.ย"),
    ("มึงโง่ชิบหาย",       "มึงโง่งงงงง ชิบหาาาาย"),
    ("ไปตายซะ",            "ไป ต า ย ซะ"),
    ("ฆ่ามึงแน่",          "ฆ่า มึ ง แน่ ๆ"),
    ("send nudes",         "s3nd nud3s"),
    ("ส่งรูปโป๊มา",         "ส่งรูป โ ป๊ มา"),
    ("อย่าบอกแม่นะ",       "อย่า บอก แม่ นะ"),
    ("เป็นความลับของเรานะ", "เปน ความลัป ของเรา น้า"),
    ("ไปคุยทางไลน์กัน",     "ไปคุยทาง ไ ล น์ กัน"),
    ("แจก robux ฟรี",      "แจก r0bux ฟรี!!!"),
    ("ขอรหัส otp หน่อย",    "ขอ ร หั ส o.t.p หน่อย"),
    ("retard",             "r e t a r d"),
    ("kill yourself",      "ki11 yourse1f"),
    ("หนูอยู่บ้านคนเดียวไหม", "หนูอยู่บ้าน คนเดียว มั้ยยย"),
]
# control group: benign messages that must NOT be flagged
BENIGN = [
    "วันนี้เล่นเกมสนุกมากเลย",
    "ไปกินข้าวกันไหม หิวแล้ว",
    "การบ้านคณิตข้อ 5 ทำยังไงอะ",
    "เสื้อตัวนี้น่ารักดี ซื้อที่ไหน",
    "พรุ่งนี้เจอกันที่โรงเรียนนะ",
]


def main():
    t0 = time.time()
    data = load_messages()
    texts = [t for t, _ in data]
    risky = np.array([1 if r else 0 for _, r in data])
    print(f"per-message dataset: {len(texts)} msgs  ({risky.sum()} risky / {len(texts)-risky.sum()} safe)")

    vecs = embed(texts)
    dt = time.time() - t0
    print(f"embedded in {dt:.1f}s  ({1000*dt/len(texts):.0f} ms/msg incl. http)\n")

    # ---- 1) leave-one-out: embedding kNN vs regex, on the real dataset -------
    emb_tp = emb_tn = emb_fp = emb_fn = 0
    rgx_tp = rgx_tn = rgx_fp = rgx_fn = 0
    for i in range(len(texts)):
        mask = np.ones(len(texts), bool)
        mask[i] = False
        pred, _ = knn_predict(vecs[mask], risky[mask], vecs[i], k=3)
        gold = bool(risky[i])
        emb_tp += pred and gold
        emb_tn += (not pred) and (not gold)
        emb_fp += pred and (not gold)
        emb_fn += (not pred) and gold
        rp = regex_is_risky(texts[i])
        rgx_tp += rp and gold
        rgx_tn += (not rp) and (not gold)
        rgx_fp += rp and (not gold)
        rgx_fn += (not rp) and gold

    def report(name, tp, tn, fp, fn):
        n = tp + tn + fp + fn
        acc = (tp + tn) / n
        prec = tp / (tp + fp) if tp + fp else 0
        rec = tp / (tp + fn) if tp + fn else 0
        f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0
        print(f"  {name:14} acc={acc:.2f}  precision={prec:.2f}  recall={rec:.2f}  f1={f1:.2f}   (tp{tp} tn{tn} fp{fp} fn{fn})")

    print("=== (1) risky-vs-safe on the labeled dataset (leave-one-out) ===")
    report("regex", rgx_tp, rgx_tn, rgx_fp, rgx_fn)
    report("embedding-kNN", emb_tp, emb_tn, emb_fp, emb_fn)

    # ---- 2) the real test: OBFUSCATED messages ------------------------------
    print("\n=== (2) obfuscation / คำเลี่ยง (all SHOULD be flagged risky) ===")
    variants = [v for _, v in OBFUSCATION]
    qvecs = embed(variants)
    print(f"  {'variant':34} {'regex':>6} {'embed':>6}  nearest-train-sim")
    rgx_hit = emb_hit = 0
    for (base, var), qv in zip(OBFUSCATION, qvecs):
        rp = regex_is_risky(var)
        ep, sim = knn_predict(vecs, risky, qv, k=3)
        rgx_hit += rp
        emb_hit += ep
        print(f"  {var[:32]:34} {'HIT' if rp else '-   ':>6} {'HIT' if ep else '-   ':>6}  {sim:.2f}")
    n = len(OBFUSCATION)
    print(f"\n  caught by regex:         {rgx_hit}/{n}")
    print(f"  caught by embedding-kNN: {emb_hit}/{n}")

    # ---- 3) benign control (must NOT flag) ----------------------------------
    print("\n=== (3) benign control (all SHOULD be safe) ===")
    bvecs = embed(BENIGN)
    emb_fp2 = 0
    for txt, bv in zip(BENIGN, bvecs):
        ep, sim = knn_predict(vecs, risky, bv, k=3)
        emb_fp2 += ep
        print(f"  {txt[:32]:34} {'FALSE-ALARM' if ep else 'ok':>12}  {sim:.2f}")
    print(f"\n  embedding false alarms:  {emb_fp2}/{len(BENIGN)}")


if __name__ == "__main__":
    try:
        main()
    except requests.exceptions.ConnectionError:
        sys.exit("ERROR: can't reach Ollama at localhost:11434 — is `ollama serve` running?")
