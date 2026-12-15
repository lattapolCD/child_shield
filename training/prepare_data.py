#!/usr/bin/env python3
"""Convert labeled chat examples into Qwen chat-format JSONL for SFT.

Input  (labeled.jsonl): one JSON per line with keys:
    messages: [{sender, text}], optional me, platform, and label (the target output object)
Output (train.jsonl / valid.jsonl, the names mlx-lm expects): one JSON per line with:
    {"messages": [{"role":"system",...},{"role":"user",...},{"role":"assistant","content": <label as JSON>}]}

The system prompt and the user layout MUST match what the backend sends at inference time
(src/services/analysis-schema.ts), or the model learns the wrong format.

Run with -I so project files on the path can't shadow stdlib:  python3 -I training/prepare_data.py ...
"""
import argparse
import json
import pathlib
import random

HERE = pathlib.Path(__file__).resolve().parent
SYSTEM = (HERE / "system_prompt.txt").read_text(encoding="utf-8").strip()


def build_user(example: dict) -> str:
    """Mirror buildUserPrompt() in analysis-schema.ts."""
    msgs = example["messages"]
    chat = "\n".join(
        f"[{i}] {m.get('sender', 'ไม่ทราบ')}: {m['text']}" for i, m in enumerate(msgs)
    )
    header_lines = []
    if example.get("platform"):
        header_lines.append(f"แพลตฟอร์ม: {example['platform']}")
    header_lines.append(
        f"ชื่อของผู้ใช้ในแชท: {example['me']}" if example.get("me")
        else "ไม่ทราบชื่อผู้ใช้ในแชท ให้อนุมานจากบริบท"
    )
    return "\n".join(header_lines) + "\n\n<chat>\n" + chat + "\n</chat>"


def to_chat(example: dict) -> dict:
    assistant = json.dumps(example["label"], ensure_ascii=False)
    return {
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": build_user(example)},
            {"role": "assistant", "content": assistant},
        ]
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", default=str(HERE / "data" / "labeled.jsonl"))
    ap.add_argument("--out", dest="out", default=str(HERE / "data"))
    ap.add_argument("--val-frac", type=float, default=0.15)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    rows = []
    with open(args.inp, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            ex = json.loads(line)
            assert "messages" in ex and "label" in ex, "each row needs messages + label"
            rows.append(to_chat(ex))

    random.Random(args.seed).shuffle(rows)
    n_val = max(1, int(len(rows) * args.val_frac)) if rows else 0
    val, train = rows[:n_val], rows[n_val:]

    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for name, part in (("train.jsonl", train), ("valid.jsonl", val)):
        with open(out / name, "w", encoding="utf-8") as f:
            for r in part:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"wrote {len(train)} train / {len(val)} val to {out}")


if __name__ == "__main__":
    main()
