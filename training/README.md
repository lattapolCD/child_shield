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

## ขั้นตอน
```
pip install unsloth datasets
# 1) เตรียมข้อมูล: labeled.jsonl -> train.jsonl / val.jsonl (รูปแบบแชทของ Qwen)
python training/prepare_data.py --in training/data/labeled.jsonl --out training/data

# 2) fine-tune ด้วย QLoRA (ใช้ GPU ~12-16GB สำหรับ 7B; ลองบน Colab/Kaggle ฟรีได้)
python training/train_qwen_lora.py

# 3) export เป็น GGUF แล้ว import เข้า Ollama
#    train_qwen_lora.py เซฟ merged GGUF ไว้ที่ training/out/qwen-chatguard.gguf
ollama create chatguard-qwen -f training/Modelfile

# 4) ใช้โมเดลที่เทรนแล้ว
OLLAMA_MODEL=chatguard-qwen CLASSIFIER=qwen npx tsx src/server.ts
```

## รูปแบบข้อมูล (`training/data/labeled.jsonl`)
หนึ่งบรรทัด = หนึ่งบทสนทนา + คำตอบที่ถูกต้อง (ตรงกับ schema ที่ backend ใช้):
```json
{"me":"mint_01","platform":"Roblox","messages":[{"sender":"darkking99","text":"น้องอายุเท่าไหร่ อย่าบอกแม่นะ"},{"sender":"darkking99","text":"ถ้าไม่ส่งรูปมา จะแฉรูปเก่า"}],"label":{"isHarassment":true,"severity":"critical","categories":["grooming","sextortion"],"findings":[{"category":"sextortion","messageIndex":1,"quote":"จะแฉรูปเก่า","reason":"ขู่เผยแพร่ภาพ"}],"summary":"...","advice":["..."],"urgent":true}}
```
- `label` ต้องตรง schema เป๊ะ (ดู `src/services/analysis-schema.ts` เป็นแหล่งอ้างอิง)
- `training/data/labeled.example.jsonl` มีตัวอย่าง 3 แถวให้ดูรูปแบบ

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
