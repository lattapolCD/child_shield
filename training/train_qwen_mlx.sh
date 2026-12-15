#!/usr/bin/env bash
# Fine-tune Qwen on a Mac (Apple Silicon) with MLX LoRA — no NVIDIA/CUDA, no Unsloth.
# Prereqs:
#   python3 -m venv .venv && source .venv/bin/activate      # clean env (avoids conda base pip breakage)
#   pip install -U mlx-lm
#   python training/prepare_data.py                         # makes training/data/train.jsonl + valid.jsonl
#
# RAM guide: 3B needs ~8-12GB free, 7B needs ~16GB+. On an 8GB Air, stick to 3B.
# Docs: https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/LORA.md
set -euo pipefail
cd "$(dirname "$0")/.."

MODEL="${MLX_MODEL:-Qwen/Qwen2.5-3B-Instruct}"   # export MLX_MODEL=Qwen/Qwen2.5-7B-Instruct if you have the RAM
DATA="training/data"
ADAPTER="training/out/adapters"
FUSED="training/out/fused"

# 1) Train the LoRA adapter (reads $DATA/train.jsonl + valid.jsonl, chat format)
python -m mlx_lm lora \
  --model "$MODEL" \
  --train \
  --data "$DATA" \
  --batch-size 1 \
  --num-layers 8 \
  --iters 400 \
  --adapter-path "$ADAPTER"

# 2) Merge adapter into the base weights and export a GGUF for Ollama
python -m mlx_lm fuse \
  --model "$MODEL" \
  --adapter-path "$ADAPTER" \
  --save-path "$FUSED" \
  --export-gguf

echo
echo "GGUF written under $FUSED/ (e.g. ggml-model-f16.gguf)."
echo "Point training/Modelfile's FROM at it, then:"
echo "  ollama create chatguard-qwen -f training/Modelfile"
echo "  OLLAMA_MODEL=chatguard-qwen CLASSIFIER=qwen npx tsx src/server.ts"
