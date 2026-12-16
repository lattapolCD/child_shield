#!/usr/bin/env python3
"""QLoRA fine-tune of Qwen2.5-7B-Instruct on the chat JSONL from prepare_data.py (via Unsloth).

CLOUD / NVIDIA ONLY. Unsloth + bitsandbytes require an NVIDIA (CUDA) GPU and DO NOT run on a Mac
(Apple Silicon). On a MacBook use train_qwen_mlx.sh instead. This path is for a free Colab/Kaggle
NVIDIA GPU: run it there, download training/out/*.gguf, then `ollama create` locally.
    pip install unsloth datasets

This is a scaffold - tune hyperparameters and the base model to your data size. For a first pass
with only a few hundred examples, consider Qwen2.5-3B-Instruct and 1-2 epochs to avoid overfitting.
"""
import pathlib

from datasets import load_dataset
from unsloth import FastLanguageModel
from unsloth.chat_templates import get_chat_template
from trl import SFTConfig, SFTTrainer

HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / "data"
OUT = HERE / "out"

MAX_SEQ = 4096
BASE_MODEL = "unsloth/Qwen2.5-3B-Instruct-bnb-4bit"  # 3B: matches the Ollama runtime + small dataset; 4-bit for low VRAM


def main() -> None:
    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=BASE_MODEL,
        max_seq_length=MAX_SEQ,
        load_in_4bit=True,
    )
    model = FastLanguageModel.get_peft_model(
        model,
        r=16,
        lora_alpha=16,
        lora_dropout=0.0,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj",
                        "gate_proj", "up_proj", "down_proj"],
        use_gradient_checkpointing="unsloth",
        random_state=42,
    )
    tokenizer = get_chat_template(tokenizer, chat_template="qwen-2.5")

    def fmt(batch):
        return {"text": [tokenizer.apply_chat_template(m, tokenize=False, add_generation_prompt=False)
                         for m in batch["messages"]]}

    ds = load_dataset("json", data_files={
        "train": str(DATA / "train.jsonl"),
        "val": str(DATA / "valid.jsonl"),
    })
    ds = ds.map(fmt, batched=True)

    trainer = SFTTrainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=ds["train"],
        eval_dataset=ds["val"],
        args=SFTConfig(
            dataset_text_field="text",
            max_seq_length=MAX_SEQ,
            per_device_train_batch_size=2,
            gradient_accumulation_steps=4,
            warmup_ratio=0.05,
            num_train_epochs=2,          # watch val loss; raise only if underfitting
            learning_rate=2e-4,
            logging_steps=10,
            eval_strategy="epoch",
            optim="adamw_8bit",
            seed=42,
            output_dir=str(OUT / "checkpoints"),
        ),
    )
    trainer.train()

    # Export a GGUF that Ollama can import (q4_k_m is a good size/quality balance).
    OUT.mkdir(parents=True, exist_ok=True)
    model.save_pretrained_gguf(str(OUT), tokenizer, quantization_method="q4_k_m")
    print(f"done. GGUF under {OUT}/  -> rename/point training/Modelfile at it, then `ollama create`")


if __name__ == "__main__":
    main()
