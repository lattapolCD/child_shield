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

