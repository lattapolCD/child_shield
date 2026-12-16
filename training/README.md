# Fine-tune Qwen สำหรับตัววิเคราะห์แชท (ครอบคลุมสถานการณ์พิเศษ)

เป้าหมาย: ทำให้ Qwen ที่รันเอง (ไม่เสียเครดิต) เก่งขึ้นในเคสที่ prompt อย่างเดียวยังพลาด —
grooming ที่ค่อย ๆ สร้าง, sextortion, สแลงไทย/ไทยปนอังกฤษในเกม, และข้อความที่ OCR อ่านมาเลอะ ๆ

ตัว backend เรียก Qwen ผ่าน Ollama อยู่แล้ว (`CLASSIFIER=qwen`) โมเดลที่ fine-tune แล้วก็แค่ import เข้า
Ollama ทับตัวเดิม ไม่ต้องแก้โค้ด backend

## แนวคิด: active learning (วนเก็บเคสที่พลาด)
1. รันของจริงด้วย Qwen + prompt (ยังไม่ fine-tune)
2. เก็บ **เคสที่โมเดลตอบผิด** — ที่ควรเตือนแต่ไม่เตือน (false negative อันตรายสุด เช่น sextortion/grooming หลุด)
   และที่เตือนเกินจริง (แซวกันเล่นแต่ขึ้น high)
3. ติดป้าย (label) เคสเหล่านั้นให้ถูก แล้วใส่เข้าชุดเทรน — เน้นเคสพิเศษและเคสที่หายาก
4. fine-tune ด้วย QLoRA → วัดผลบนชุดทดสอบที่กันไว้ → ถ้าดีขึ้นค่อย deploy
5. วนซ้ำ ยิ่งเจอเคสใหม่ (สแลงใหม่ มุกหลอกใหม่) ยิ่งเพิ่มเข้าไป

> หัวใจคือ **ข้อมูล** ไม่ใช่โมเดล: grooming/sextortion/scam ไม่มีในชุดสาธารณะไทย ต้องติดป้ายเอง
> (ขอความยินยอมแล้ว, ปิดบังข้อมูลส่วนตัว) โมเดล base เป็นแค่จุดเริ่ม

## เตรียมเครื่อง (ทำครั้งเดียว)
```bash
# ใช้ venv จาก Homebrew Python — อย่าใช้ conda base
# (conda ทำให้ pip เพี้ยน "Invalid version: 'music'" และ MLX ไปโหลด MPICH ของ anaconda แล้ว crash)
conda deactivate 2>/dev/null; deactivate 2>/dev/null
/opt/homebrew/bin/python3.10 -m venv .venv && source .venv/bin/activate

# Ollama (ไว้รันโมเดลที่เทรนแล้ว) — ถ้ายังไม่มี
brew install ollama        # หรือโหลดจาก https://ollama.com/download
```

## เตรียมข้อมูล (ทุกแพลตฟอร์ม)
```bash
python training/prepare_data.py     # อ่าน training/data/labeled.jsonl -> train.jsonl + valid.jsonl
```
> `labeled.jsonl` คือไฟล์ข้อมูลจริงของคุณ (มี starter ให้แล้ว คัดลอกจากตัวอย่าง) เพิ่มเคสที่อยากให้ detect ลงไป

## เทรน — เลือกทางตามเครื่อง

### ทาง A: Mac (Apple Silicon) ด้วย MLX  ← เครื่องคุณใช้ทางนี้
Unsloth/QLoRA ใช้ **ไม่ได้บน Mac** (ต้องการ NVIDIA CUDA) บน Mac ใช้ **MLX** ของ Apple แทน:
```bash
pip install -U mlx-lm
bash training/train_qwen_mlx.sh          # เทรน + merge + export GGUF (ดีฟอลต์ Qwen2.5-3B)
# RAM: 3B ต้องว่าง ~8-12GB, 7B ต้อง ~16GB+ ; 7B ตั้ง  export MLX_MODEL=Qwen/Qwen2.5-7B-Instruct
```

### ทาง B: Cloud GPU (ฟรี Colab/Kaggle) ด้วย Unsloth
เร็วและประหยัด VRAM แต่ต้องมีการ์ด NVIDIA — รันบน Colab แล้วโหลด GGUF กลับมา:
```bash
pip install unsloth datasets
python training/train_qwen_lora.py       # export GGUF ไว้ใต้ training/out/
```

## import เข้า Ollama แล้วใช้งาน
```bash
# แก้บรรทัด FROM ใน training/Modelfile ให้ชี้ไฟล์ .gguf ที่เทรนได้ (ดูคอมเมนต์ในไฟล์)
ollama create chatguard-qwen -f training/Modelfile
OLLAMA_MODEL=chatguard-qwen CLASSIFIER=qwen npx tsx src/server.ts
```

## รูปแบบข้อมูล (`training/data/labeled.jsonl`)
หนึ่งบรรทัด = หนึ่งบทสนทนา + คำตอบที่ถูกต้อง (ตรงกับ schema ที่ backend ใช้):
```json
{"me":"mint_01","platform":"Roblox","messages":[{"sender":"darkking99","text":"น้องอายุเท่าไหร่ อย่าบอกแม่นะ"},{"sender":"darkking99","text":"ถ้าไม่ส่งรูปมา จะแฉรูปเก่า"}],"label":{"isHarassment":true,"severity":"critical","categories":["grooming","sextortion"],"findings":[{"category":"sextortion","messageIndex":1,"quote":"จะแฉรูปเก่า","reason":"ขู่เผยแพร่ภาพ"}],"summary":"...","advice":["..."],"urgent":true}}
```
- `label` ต้องตรง schema เป๊ะ (ดู `src/services/analysis-schema.ts` เป็นแหล่งอ้างอิง)
- `training/data/labeled.example.jsonl` มี seed สังเคราะห์ ~47 แถว ครอบทุกหมวด (grooming, sextortion, sexual_harassment, bullying, threat, doxxing, scam, self_harm, และ benign กัน false positive) — คัดลอกเป็น `labeled.jsonl` แล้วเติมเคสจริง (ขอความยินยอม + ปิดบังข้อมูลส่วนตัว) ทับได้เลย

## เคล็ดลับให้ "ครอบคลุม"
- **สมดุลคลาส**: เคส grooming/sextortion/self_harm มักน้อย ให้ oversample หรือถ่วงน้ำหนัก
- **ใส่เคสกำกวม**: แซวกันเล่น, คำหยาบในเกมปกติ, ประชด → สอนให้ไม่ alert เกิน
- **ใส่ข้อความแบบ OCR เลอะ**: ตัดคำผิด สะกดเพี้ยน เพื่อให้ทนกับ input จากการแคปจอ
- **ไทยปนอังกฤษ + สแลง**: Qwen base รองรับหลายภาษาอยู่แล้ว การ fine-tune ช่วยเรื่องสแลงเฉพาะกลุ่ม
- **วัดผลแยกต่อ category** โดยเฉพาะ **recall ของ sextortion/self_harm** (พลาดแล้วอันตราย) ก่อนตัดสินใจ deploy

## ทางเลือกเครื่องมือ
- **Unsloth** (สคริปต์นี้) — เร็ว ประหยัด VRAM เหมาะกับการเริ่ม
- **Llama-Factory** — UI/config ครบ เหมาะถ้าชอบตั้งค่าแบบ declarative
- **transformers + peft** ตรง ๆ — ควบคุมละเอียดสุด แต่เขียนเองเยอะ
