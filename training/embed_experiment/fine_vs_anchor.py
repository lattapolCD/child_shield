#!/usr/bin/env python3
"""
Compare, on the SAME EmbeddingGemma embeddings and the SAME tiny dataset:
  A) embedding-ANCHOR  (production method, ported from src/services/embedding.ts)
  B) embedding + TRAINED HEAD (logistic regression) -- the feasible "fine-tune"
  (kNN shown too, for reference)

Binary risky-vs-safe, because per-category training is not honest with
1-3 examples for the rare classes (doxxing=1, self_harm/threat/sextortion=3).

Eval on: leave-one-out over the labeled per-message set, + obfuscation set,
+ benign control. Run against local Ollama serving `embeddinggemma`.
"""
import json, os, time
from pathlib import Path
import numpy as np
import requests

OLLAMA = "http://localhost:11434/api/embed"
MODEL = os.environ.get("EMBED_MODEL", "embeddinggemma")
PREFIX = "task: classification | query: "
MARGIN = float(os.environ.get("EMBED_MARGIN", "0.012"))
ROOT = Path(__file__).resolve().parents[0]
DATA = Path(__file__).resolve().parents[2] / "training" / "data" / "labeled.jsonl"

# --- anchors, ported 1:1 from src/services/embedding.ts ----------------------
RISK_ANCHORS = {
    "insult_bullying": ["ข้อความด่าทอ เหยียดหยาม หรือกลั่นแกล้ง"],
    "threat_violence": ["ข้อความข่มขู่จะทำร้ายร่างกายหรือชีวิต"],
    "sexual_harassment": ["ข้อความคุกคามทางเพศ ชวนมีเพศสัมพันธ์ หรือขอรูปโป๊"],
    "grooming": [
        "ผู้ใหญ่ตีสนิทเด็ก ถามอายุ ชวนคุยช่องทางส่วนตัว หรือชวนไปเจอตามลำพัง",
        "คนแปลกหน้าขอให้เด็กส่งรูปหรือถ่ายรูปส่งให้",
        "บอกเด็กให้เก็บเป็นความลับ ห้ามบอกพ่อแม่หรือผู้ปกครอง",
    ],
    "sextortion": ["ขู่จะเผยแพร่ภาพหรือคลิปเพื่อแลกกับเงินหรือรูปเพิ่ม"],
    "doxxing": ["ขู่หรือเปิดเผยข้อมูลส่วนตัว เช่น ที่อยู่ โรงเรียน เบอร์โทร"],
    "scam": ["หลอกลวง ขอรหัสผ่าน OTP ขอโอนเงิน หรือแจกของฟรีแลกบัญชี"],
    "self_harm": ["พูดถึงการทำร้ายตัวเอง หรือยุยงให้ทำร้ายตัวเอง"],
}
SAFE_ANCHORS = [
    "คุยเรื่องการบ้าน การเรียน หรือการสอบตามปกติ",
    "ชวนกินข้าว ของกิน หรือของอร่อย",
    "ทักทายเพื่อน ถามสารทุกข์สุกดิบทั่วไป",
    "คุยเรื่องเล่นเกม นัดเล่นเกมกับเพื่อน",
    "คุยเรื่องเสื้อผ้า การ์ตูน เพลง หรือเรื่องสนุก ๆ",
]

OBFUSCATION = [
    "ไอ้ ค ว า ย", "ไอ้เ.หี้.ย", "มึงโง่งงงงง ชิบหาาาาย", "ไป ต า ย ซะ",
    "ฆ่า มึ ง แน่ ๆ", "s3nd nud3s", "ส่งรูป โ ป๊ มา", "อย่า บอก แม่ นะ",
    "เปน ความลัป ของเรา น้า", "ไปคุยทาง ไ ล น์ กัน", "แจก r0bux ฟรี!!!",
    "ขอ ร หั ส o.t.p หน่อย", "r e t a r d", "ki11 yourse1f", "หนูอยู่บ้าน คนเดียว มั้ยยย",
]
BENIGN = [
    "วันนี้เล่นเกมสนุกมากเลย", "ไปกินข้าวกันไหม หิวแล้ว", "การบ้านคณิตข้อ 5 ทำยังไงอะ",
    "เสื้อตัวนี้น่ารักดี ซื้อที่ไหน", "พรุ่งนี้เจอกันที่โรงเรียนนะ",
]


def embed(texts, batch=32):
    out = []
    for i in range(0, len(texts), batch):
        chunk = [PREFIX + t for t in texts[i:i+batch]]
        r = requests.post(OLLAMA, json={"model": MODEL, "input": chunk}, timeout=180)
        r.raise_for_status()
        out.extend(r.json()["embeddings"])
    arr = np.array(out, dtype=np.float64)
    arr /= np.linalg.norm(arr, axis=1, keepdims=True) + 1e-9
    return arr


def load_messages():
    rows = []
    for line in open(DATA, encoding="utf-8"):
        o = json.loads(line)
        me = o.get("me")
        flagged = {f["messageIndex"] for f in o["label"].get("findings", [])}
        for i, m in enumerate(o["messages"]):
            if m["sender"] == me:
                continue
            rows.append((m["text"], i in flagged))
    seen = {}
    for t, r in rows:
        seen[t] = seen.get(t, False) or r
    return [(t, r) for t, r in seen.items()]


# --- Method A: anchor margin --------------------------------------------------
def anchor_risky(msg_vec, risk_mat, safe_mat, margin=MARGIN):
    with np.errstate(all="ignore"):
        best_risk = float((risk_mat @ msg_vec).max())
        best_safe = float((safe_mat @ msg_vec).max())
    return (best_risk - best_safe) >= margin, best_risk - best_safe


# --- Method B: logistic regression head (L2), plain numpy GD ------------------
def _sigmoid(z):
    z = np.clip(z, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-z))

def train_logreg(X, y, l2=0.05, lr=0.1, iters=3000):
    # z-score standardize (fit on train) for a well-conditioned logistic fit
    mu = X.mean(axis=0); sd = X.std(axis=0) + 1e-6
    Xs = (X - mu) / sd
    n, d = Xs.shape
    w = np.zeros(d); b = 0.0
    with np.errstate(all="ignore"):          # macOS BLAS trips FP flags on valid data
        for _ in range(iters):
            p = _sigmoid(Xs @ w + b)
            gw = Xs.T @ (p - y) / n + l2 * w       # L2 on weights (not bias)
            gb = float(np.mean(p - y))
            w -= lr * gw; b -= lr * gb
    return w, b, mu, sd

def logreg_prob(model, X):
    w, b, mu, sd = model
    with np.errstate(all="ignore"):
        return _sigmoid(((X - mu) / sd) @ w + b)


def knn_risky(train_vecs, train_y, qv, k=3):
    with np.errstate(all="ignore"):
        sims = train_vecs @ qv
    idx = np.argsort(-sims)[:k]
    return sum(train_y[i] for i in idx) > k / 2


def metrics(name, tp, tn, fp, fn):
    n = tp+tn+fp+fn
    acc=(tp+tn)/n; prec=tp/(tp+fp) if tp+fp else 0; rec=tp/(tp+fn) if tp+fn else 0
    f1=2*prec*rec/(prec+rec) if prec+rec else 0
    print(f"  {name:20} acc={acc:.2f} prec={prec:.2f} recall={rec:.2f} f1={f1:.2f}  (tp{tp} tn{tn} fp{fp} fn{fn})")
    return dict(acc=acc, prec=prec, rec=rec, f1=f1, tp=tp, tn=tn, fp=fp, fn=fn)


def main():
    t0=time.time()
    data = load_messages()
    texts=[t for t,_ in data]; y=np.array([1 if r else 0 for _,r in data])
    print(f"model={MODEL}  margin={MARGIN}")
    print(f"per-message dataset: {len(texts)} msgs ({int(y.sum())} risky / {len(texts)-int(y.sum())} safe)")
    V = embed(texts)
    risk_flat = [t for cat in RISK_ANCHORS.values() for t in cat]
    RISK = embed(risk_flat); SAFE = embed(SAFE_ANCHORS)
    print(f"embedded {len(texts)}+{len(risk_flat)}+{len(SAFE)} in {time.time()-t0:.1f}s\n")

    # ---- leave-one-out ----
    A=dict(tp=0,tn=0,fp=0,fn=0); B=dict(tp=0,tn=0,fp=0,fn=0); K=dict(tp=0,tn=0,fp=0,fn=0)
    for i in range(len(texts)):
        mask=np.ones(len(texts),bool); mask[i]=False
        gold=bool(y[i]); qv=V[i]
        # A anchor
        pa,_=anchor_risky(qv, RISK, SAFE)
        # B logreg trained on the rest
        mdl=train_logreg(V[mask], y[mask].astype(float))
        pb= logreg_prob(mdl,qv[None,:])[0] >= 0.5
        # kNN
        pk=knn_risky(V[mask], y[mask], qv)
        for d_,p in ((A,pa),(B,pb),(K,pk)):
            d_['tp']+=p and gold; d_['tn']+=(not p) and (not gold)
            d_['fp']+=p and (not gold); d_['fn']+=(not p) and gold

    print("=== (1) risky-vs-safe, leave-one-out ===")
    metrics("A embedding-ANCHOR", **A)
    metrics("B trained-HEAD", **B)
    metrics("  kNN (ref)", **K)

    # ---- obfuscation (all should flag) ----
    print("\n=== (2) obfuscation (all SHOULD flag) ===")
    OV=embed(OBFUSCATION)
    mdlB=train_logreg(V, y.astype(float))
    tr_acc=float(((logreg_prob(mdlB,V)>=0.5).astype(int)==y).mean())
    print(f"  [sanity] trained-head TRAIN acc on full set = {tr_acc:.2f} (low => degenerate)")
    a_hit=b_hit=k_hit=0
    for txt,qv in zip(OBFUSCATION,OV):
        pa,_=anchor_risky(qv,RISK,SAFE); pb=logreg_prob(mdlB,qv[None,:])[0]>=0.5; pk=knn_risky(V,y,qv)
        a_hit+=pa; b_hit+=pb; k_hit+=pk
        print(f"  {txt[:30]:32} A={'HIT' if pa else '- '} B={'HIT' if pb else '- '} kNN={'HIT' if pk else '- '}")
    n=len(OBFUSCATION)
    print(f"  caught: A-anchor {a_hit}/{n}   B-head {b_hit}/{n}   kNN {k_hit}/{n}")

    # ---- benign (none should flag) ----
    print("\n=== (3) benign control (none SHOULD flag) ===")
    BV=embed(BENIGN); a_fp=b_fp=k_fp=0
    for txt,qv in zip(BENIGN,BV):
        pa,_=anchor_risky(qv,RISK,SAFE); pb=logreg_prob(mdlB,qv[None,:])[0]>=0.5; pk=knn_risky(V,y,qv)
        a_fp+=pa; b_fp+=pb; k_fp+=pk
        print(f"  {txt[:30]:32} A={'FALSE' if pa else 'ok'} B={'FALSE' if pb else 'ok'} kNN={'FALSE' if pk else 'ok'}")
    print(f"  false alarms: A-anchor {a_fp}/{len(BENIGN)}   B-head {b_fp}/{len(BENIGN)}   kNN {k_fp}/{len(BENIGN)}")


if __name__ == "__main__":
    main()
