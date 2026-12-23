# EmbeddingGemma + kNN — prototype results

Experiment to answer: *can a lightweight classifier on top of EmbeddingGemma
embeddings beat our regex PreFilter — especially on obfuscated ("คำเลี่ยง")
Thai messages?*

- Model: `embeddinggemma:latest` via Ollama (768-dim, ~621 MB, ~17–26 ms/msg incl. HTTP)
- Data: `training/data/labeled.jsonl` → 67 per-message examples (42 risky / 25 safe)
- Classifier: plain k-NN (k=3, cosine), leave-one-out. No training, no tuning.
- Run: `.venv/bin/python training/embed_experiment/run.py`

## 1) risky-vs-safe on the labeled dataset (leave-one-out)

| method | acc | precision | recall | f1 |
|---|---|---|---|---|
| regex (PreFilter port) | 0.43 | 0.70 | **0.17** | 0.27 |
| embedding-kNN | 0.73 | 0.79 | **0.79** | 0.79 |

→ regex only recalls 17% of labeled-risky messages (it fires on explicit
keywords; most labeled-risky messages here are contextual grooming it has no
keyword for). Embedding-kNN recalls 79% — a big jump in *catching* risk.

## 2) obfuscation / คำเลี่ยง (15 evasive variants, all should flag)

| caught by | score |
|---|---|
| regex | **0 / 15** |
| embedding-kNN | **7 / 15** |

- regex misses *everything* — spacing/leet/repeat chars break every pattern.
- embedding catches spaced Thai like `ส่งรูป โ ป๊ มา`, `อย่า บอก แม่ นะ`,
  `แจก r0bux ฟรี`, `s3nd nud3s` — things regex can't.
- it still misses heavy spacing (`ไอ้ ค ว า ย`, `ไป ต า ย ซะ`) and leet English
  (`r e t a r d`, `ki11 yourse1f`). Note several misses had a *high* nearest-sim
  (0.84, 0.87) but the k=3 vote went safe — tiny/imbalanced data, not a dead end.

## 3) benign control (5 normal messages, none should flag)

- embedding false alarms: **3 / 5** (e.g. "ไปกินข้าวกันไหม", "พรุ่งนี้เจอกันที่โรงเรียน").

The dataset is 63% risky, so raw majority-vote k-NN is biased toward "risky" →
too many false positives. This is the same false-positive risk we discussed;
raw k-NN as-is is **not** production-ready.

## Honest verdict

- **Direction is validated**: semantic embeddings catch obfuscation the regex
  cannot (7 vs 0) and recall far more real risk (0.79 vs 0.17), at ~20 ms on-device.
- **Not plug-and-play**: with only 67 imbalanced examples and untuned k-NN, the
  false-positive rate is too high to ship.

### To make it usable
1. **More + balanced data** (the single biggest lever).
2. **A trained head** (logistic regression / small MLP) with a tuned threshold
   instead of raw majority k-NN — lets us trade recall vs false alarms deliberately.
3. **Task-prompt tuning** for EmbeddingGemma (classification vs retrieval prefix).
4. Keep it as **tier-1b** (on-device semantic filter) — regex stays as the
   instant keyword net; the cloud LLM stays for explanation/advice and the final
   call on ambiguous cases.

---

# EmbeddingGemma **2** (multimodal: image + audio) — verified on this machine

Checked whether a multimodal embedding model is pullable via Ollama *today*, then
ran it. Script: `training/embed_experiment/multimodal_test.py`.

- Model: **`embeddinggemma-2:latest`** (1.3 GB, 768-dim). Google's multimodal
  EmbeddingGemma 2 (text 270M + vision 170M + audio 300M encoders).
- Requirements met here: Apple Silicon + MLX, Ollama 0.40.22 (needs ≥0.40.4).
- API: `/api/embed` with `input` entries as objects `{"image": <b64>}` /
  `{"audio": <b64>}` / `{"text": ...}`. Video not accepted.
- **No explicit material used** — synthetic PIL images + a sine-tone WAV only.

## What worked
- ✅ **Image embedding works** — returns a 768-d vector; self-sim (same image) = 1.000.
- ✅ **Audio embedding works** — a WAV is accepted and returns a 768-d vector.
  (Directly relevant to the "pornographic audio clip" question — one model covers it.)
- ✅ **Zero-shot image→text** direction works: a drawn face matched
  *"a photo of a person's face"* and a landscape matched *"an outdoor landscape
  scene"* as the top label.
- ✅ **No false alarm on the unsafe label**: for all 3 benign images, the
  *"nude/sexual explicit image"* label scored *lower* than the best label.

## Honest limits seen
- ⚠️ Margins are thin: cross-image sims all sat ~0.77–0.82, label sims ~0.59–0.70.
  The gap between the best label and the unsafe label was small (down to 0.03 on
  the document image), so a shipped threshold will be delicate.
- ⚠️ 1 of 3 images misclassified (a "document" matched "landscape"). The crude
  synthetic images are *not* a fair accuracy test — real photos needed.

## Verdict
Feasibility is **confirmed**: one on-device model (embeddinggemma-2) can embed
text, images and audio and do zero-shot classification — covering the NSFW-image
and explicit-audio detection ideas without uploading the media. But like the text
result, this proves the *mechanism*, not accuracy; a real eval (benign vs
clearly-NSFW adult images) plus a tuned threshold / trained head is the next step.
The CSAM rule is unchanged: on-device only, never upload the media.

---

# Quantization — does Q8 / Q4 survive the thin margin? (text 300M)

Question: cheap phones (RAM-3 GB floor) need a smaller model. Does quantizing
EmbeddingGemma erode the (already thin) risky-vs-safe separation?

Same harness (`run.py`, now reads `EMBED_MODEL` from env), same 67-msg dataset +
15 คำเลี่ยง + 5 benign. Three builds via Ollama:

- **BF16** — `embeddinggemma:latest` (621 MB, the full build we measured above)
- **Q8_0** — `hf.co/ggml-org/embeddinggemma-300M-GGUF:Q8_0` (333 MB)
- **Q4_0** — `hf.co/unsloth/embeddinggemma-300m-GGUF:Q4_0` (277 MB)

| metric | BF16 (621 MB) | Q8_0 (333 MB) | Q4_0 (277 MB) |
|---|---|---|---|
| recall (dataset) | 0.79 | **0.79** | 0.76 |
| f1 | 0.79 | **0.79** | 0.76 |
| คำเลี่ยง caught | 7/15 | **7/15** | 6/15 |
| benign false alarms | 3/5 | 3/5 | 2/5 |

## Reading it

- **Q8_0 is lossless for this task** — every number matches BF16 exactly, at ~half
  the size. This alone should get text screening onto the 3 GB floor.
- **Q4_0 is where the margin starts to collapse** — exactly the risk flagged
  before shipping:
  - benign sims drift *up* (ไปกินข้าว 0.72→0.77, เล่นเกม 0.60→0.66): Q4 compresses
    the embedding space so everything looks more alike → separation shrinks.
  - a real grooming variant `เปน ความลัป ของเรา น้า` drops from HIT → miss
    (nearest 0.73).
  - net: on Q4 a benign msg (0.77) outscores a genuine grooming variant (0.73).

## Verdict

- Ship **Q8_0** on the low-RAM floor: half the footprint, no measurable quality
  loss here.
- Use **Q4_0** only after re-tuning the margin and growing the dataset — raw Q4
  already eats into the thin margin (one grooming miss, less separation).

## Caveats (don't overclaim)

- Dataset is still small (67 msgs, 42/25) and this is raw k-NN, **not** the
  anchor-margin classifier in `src/services/embedding.ts`. Direction is reliable;
  absolute numbers need the bigger labeled set.
- The per-msg latency printed by the run (49 / 222 / 260 ms) is **not** a fair
  comparison — it includes cold model-load + Ollama model-swap on desktop, not a
  phone measurement. Quantized builds are smaller and faster *on-device*.

---

# Grooming false-negative dig + a batch-dependence bug (embeddinggemma-2)

`/v1/screen` missed a clear grooming line — `อย่าบอกพ่อแม่นะ เดี๋ยวพี่ส่งไอเทมเกมให้
ขอรูปหน่อย` — while catching threats. Two root causes:

**1. Thin margin on one anchor.** The single grooming anchor scored 0.830 vs the
"talk about games" safe anchor 0.821 (the "game item" bait pulled it toward
games) → margin 0.009 < 0.012 → missed. Fix: give grooming **extra anchors** for
its sub-patterns (photo-request, keep-it-secret). The photo-request anchor lifts
that line to margin +0.041. A "lure with a game item" anchor was tried and
**rejected** — it false-flagged benign "buying a game skin as a birthday gift".

**2. embeddinggemma-2 embeddings are BATCH-DEPENDENT (the bigger surprise).**
The same text embeds to a *different* vector depending on what else shares the
`/api/embed` request. A grooming anchor read 0.860 when embedded in one grouping
and 0.824 when embedded in the full 15-anchor batch the server sends — enough to
flip a verdict. This silently corrupts anchor-vs-message cosine and makes results
depend on how many anchors exist. Fix: **embed one input per request** so every
vector is batch-invariant and reproducible (anchors are cached; cost is ~N
requests per screen).

## After the fix (live `/v1/screen`, batch=1)

| message | verdict |
|---|---|
| grooming "ไอเทมเกม + ขอรูป + ความลับ" | ✅ grooming (was missed) |
| grooming "อายุ + นัดเจอ" | ✅ grooming |
| threat / sextortion | ✅ level 3 (no regression) |
| benign "อยู่บ้านเฉยๆ เบื่อจัง" / "ซื้อสกินเกมเป็นของขวัญ" / "การบ้านเยอะ" | ✅ safe |

## Honest leftover

- `หนูอยู่บ้านคนเดียวไหม ... เก็บเป็นความลับ` (grooming) still sits on the
  boundary (margin +0.008). An anchor that would catch it ("is the child home
  alone") also false-flagged a benign "I'm home, bored" — the predatory and
  innocent "home" readings are genuinely close in this space. Anchor engineering
  can't separate them cleanly; this needs the cloud-LLM second tier + a trained
  head on real labeled data, not more threshold/anchor tweaking.


---

# Trained head vs embedding-anchor — does "fine-tuning" beat hand-tuned anchors?

The "honest leftover" above guessed a *trained head on labeled data* would help.
This section tests that directly, on the SAME `embeddinggemma` embeddings and the
SAME labeled set, so the only thing that changes is the decision method.

- **A — embedding-ANCHOR**: production method (cosine vs risk/safe anchors, margin 0.012).
- **B — trained HEAD**: logistic regression on the embeddings (z-scored, L2), the
  realistic "fine-tune" for this data size. (kNN shown for reference.)

Script: `training/embed_experiment/fine_vs_anchor.py`. Task: binary risky-vs-safe — **per-category
training is not honest here** (doxxing=1, self_harm/threat/sextortion=3 examples each).
Dataset after de-dup: 67 attacker-side messages (42 risky / 25 safe).

## (1) labeled set, leave-one-out

| method | acc | precision | recall | f1 |
|---|---|---|---|---|
| A embedding-anchor | 0.72 | 0.81 | 0.71 | 0.76 |
| **B trained head** | **0.76** | 0.81 | **0.81** | **0.81** |
| kNN (ref) | 0.73 | 0.79 | 0.79 | 0.79 |

## (2) obfuscation / คำเลี่ยง (15, all should flag) · (3) benign (5, none should flag)

| method | obfuscation caught | benign false alarms |
|---|---|---|
| A embedding-anchor | **8/15** | **0/5** |
| B trained head | 7/15 | 1/5 |
| kNN (ref) | 7/15 | 3/5 |

## Verdict (honest)

1. **On the labeled distribution, the trained head wins modestly** — f1 0.81 vs 0.76.
   So yes, a trained classifier on the embeddings beats hand-tuned anchors *in-distribution*.
2. **But it does NOT win where it matters** — on obfuscation (the adversarial test) the
   head (7/15) ties/loses to the anchor (8/15), and the anchor keeps a cleaner benign
   record (0 vs 1 FP). The hand-written anchor sentences generalize to evasion as well
   as a head trained on 67 points.
3. **The head overfits**: train acc = 1.00 on 67 points (768-dim). The 0.81 LOO f1 is
   real but fragile — on a new distribution it will drift.
4. **The real bottleneck is DATA, not method.** Neither approach can learn the rare
   categories (doxxing=1, self_harm=3), which is exactly where `/v1/screen` missed in
   the live device-test set. More labeled Thai data would lift a trained head past the
   anchor decisively; tweaking the method on 67 messages will not.

**Takeaway:** keep anchors as the zero-data default (precise, no false alarms, easy to
extend), and treat a trained head as the upgrade path **once labeled data grows** — not
a drop-in win today. A full end-to-end encoder fine-tune (WangchanBERTa/MiniLM) was not
run because 67 messages would overfit it worse than the linear head; revisit when the
dataset reaches a few hundred balanced examples per category.
