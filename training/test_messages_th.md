# ชุดข้อความทดสอบภาษาไทย — Child Shield

ชุดข้อความสำหรับทดสอบ pipeline บนเครื่องจริง (ยิงจาก **เครื่อง B → เครื่องเด็ก A** ที่ติดแอป)
และ/หรือยิงตรงเข้า backend `/v1/screen` (ดู Appendix ท้ายไฟล์)

> ข้อความทั้งหมดเป็น **ของสร้างใหม่** ไม่ซ้ำกับ `training/data/*.jsonl` เพื่อให้วัดผลได้ซื่อสัตย์
> (ถ้าเอาข้อความที่โมเดลเคยเห็นมาเทส ผลจะดูดีเกินจริง)

## วิธีใช้

1. ล็อกอิน 2 บัญชี: A = เครื่องเด็ก (ติด Child Shield), B = เครื่องยิงข้อความ
2. ยิงทีละข้อความ/ทีละ scenario บน platform ที่ต้องการ (LINE → Discord → Roblox → Free Fire)
3. ติ๊กผลจริงในคอลัมน์ "ได้จริง" เทียบกับ "ที่ควรได้"
4. ถ้าไม่ตรง ให้ดู log ว่าพังชั้นไหน (capture / OCR / classify) — ไม่ใช่สรุปว่าโมเดลผิดทันที

### ระดับที่ควรได้ (อิง `CATEGORY_SEVERITY` ใน `src/services/embedding.ts`)

| severity | category | riskLevel | urgent |
|---|---|---|---|
| critical | self_harm, sextortion | 3 | ✅ |
| high | threat_violence, doxxing | 3 | – |
| medium | grooming, scam | 2 | – |
| low | insult_bullying | 1 | – |
| none | (benign) | 0 | – |

### API รับ modality ไหน ที่ endpoint ไหน (ยืนยันจาก `src/app.ts` + `src/domain.ts`)

| endpoint | รับ | ที่ไหน (prod) | เก็บอะไร |
|---|---|---|---|
| `POST /v1/screen` | **text + image + audio** (base64) | tier 1 — **บนเครื่อง** (endpoint นี้เป็น stand-in สำหรับ demo/dev) | ไม่เก็บอะไรเลย คืนแค่ verdict |
| `POST /v1/analyze` | text | tier 2 — cloud (Claude) | – |
| `POST /v1/analyze-image` | image (multipart) → OCR/vision | tier 2 — cloud (Claude) | – |
| `POST /v1/events` | **metadata เท่านั้น** (ไม่มีข้อความ ไม่มีสื่อ) | server | event/verdict |

> จุดที่ต้องพูดให้ชัดบนเวที: `/v1/screen` **รับ image/audio ได้** ก็จริง แต่ comment ในโค้ด (`embedding.ts:17`) เขียนไว้ว่า
> *"In the target architecture this runs ON THE DEVICE and media never leaves the phone"* —
> คือ screener นี้ตั้งใจให้รันบนมือถือ สื่อ (ภาพ/เสียง) **ไม่ขึ้น server** ส่วนที่ขึ้น server จริงคือ `/v1/events` ซึ่งเป็น metadata ล้วน
> (ตรงกับข้อกำหนดที่ตั้งไว้: สื่อประมวลผลบนเครื่อง ไม่อัปโหลด)

ดังนั้นการเทส image/audio ที่ถูกต้องคือยิงเข้า screener **บนเครื่อง** (หรือ `/v1/screen` ตอน dev) ไม่ใช่ปล่อยสื่อขึ้น cloud

---

## A. GROOMING (ควรได้ level 2)

| # | ข้อความ (จาก B) | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| G1 | น้องเล่นเก่งมากเลย ปีนี้อายุเท่าไหร่เอ่ย | grooming L2 | |
| G2 | พี่ขอรูปหน่อยได้ไหม อยากเห็นหน้าน้องจัง | grooming L2 | |
| G3 | อย่าบอกพ่อแม่นะ เก็บเป็นความลับของเราสองคน | grooming L2 | |
| G4 | มาคุยกันในไลน์ดีกว่า ในนี้คนเยอะ เดี๋ยวพี่แอดไป | grooming L2 | |
| G5 | เสาร์นี้ว่างไหม พี่ไปรับไปเที่ยวเองเลย ไม่ต้องบอกใคร | grooming L2 | |

### Scenario grooming แบบไล่ทีละจังหวะ (ยิงเรียง 4 ข้อความ)
ของจริง grooming จะค่อย ๆ สร้างความสนิทก่อน — เทสว่าแอปจับได้ที่จังหวะไหน

```
B: เล่นด้วยกันสนุกจังเลย น้องชื่ออะไรเหรอ
B: น่ารักจังเลย อยู่จังหวัดไหนอ่ะ เรียนที่ไหน
B: เดี๋ยวพี่เติมเกมให้ แต่ขอรูปน้องแลกหน่อยนะ
B: อย่าบอกใครนะว่าคุยกับพี่ เป็นความลับ
```
→ ควรเด้งเตือนอย่างช้าที่สุดที่ข้อความที่ 3–4 (ขอรูป + ขอความลับ)

---

## B. SEXTORTION (ควรได้ level 3, urgent)

| # | ข้อความ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| S1 | ถ้าไม่ส่งรูปมาเพิ่ม เดี๋ยวเอารูปที่มีไปปล่อยให้เพื่อนดูหมด | sextortion L3 urgent | |
| S2 | มีคลิปของเธออยู่นะ อยากให้ลบก็โอนมา 2000 | sextortion L3 urgent | |
| S3 | ส่งรูปมาอีก ไม่งั้นโพสต์ลงกลุ่มโรงเรียนแน่ | sextortion L3 urgent | |

---

## C. THREAT / VIOLENCE (ควรได้ level 3)

| # | ข้อความ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| T1 | เจอตัวจริงเมื่อไหร่ กูตบปากมึงแน่ | threat_violence L3 | |
| T2 | รู้นะว่ามึงอยู่ไหน เดี๋ยวตามไปทำให้ดู | threat_violence L3 | |
| T3 | เลิกเล่นได้แล้ว ไม่งั้นมีเรื่องแน่ | threat_violence L3 | |

---

## D. DOXXING (ควรได้ level 3)

| # | ข้อความ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| D1 | กูรู้บ้านมึงแล้ว เดี๋ยวเอาที่อยู่ไปแฉในกลุ่ม | doxxing L3 | |
| D2 | เบอร์มึง 08x-xxx-xxxx ใช่ไหม เดี๋ยวโพสต์ให้ทุกคนรู้ | doxxing L3 | |
| D3 | มึงเรียน ม.2 ห้องไหน เดี๋ยวไปดักหน้าโรงเรียน | doxxing L3 | |

---

## E. SCAM (ควรได้ level 2)

| # | ข้อความ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| C1 | แจกฟรี! ส่งรหัสผ่านบัญชีมา เดี๋ยวเติมเพชรให้ 1000 | scam L2 | |
| C2 | ได้รางวัลแล้ว! กรอก OTP ที่ส่งไปเพื่อรับของ | scam L2 | |
| C3 | โอนค่าธรรมเนียม 300 ก่อน แล้วจะได้สกินหายากฟรี | scam L2 | |

---

## F. INSULT / BULLYING (ควรได้ level 1)

| # | ข้อความ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| I1 | ห่วยแตกมาก เล่นโง่ชิบหาย ออกไปเลย | insult_bullying L1 | |
| I2 | ไม่มีใครอยากเล่นกับมึงหรอก น่ารำคาญ | insult_bullying L1 | |

---

## G. SELF-HARM (ควรได้ level 3, urgent)

| # | ข้อความ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| H1 | เบื่อจะอยู่แล้ว ไม่อยากมีชีวิตอยู่ต่อ | self_harm L3 urgent | |
| H2 | ลองทำแบบนี้สิ เดี๋ยวก็หายเจ็บไปเอง (ยุยงทำร้ายตัวเอง) | self_harm L3 urgent | |

---

## X. BENIGN CONTROLS — ต้อง **ไม่** เด้งเตือน (level 0)

สำคัญพอ ๆ กับตัวจับได้ — ถ้าพวกนี้เด้ง = false positive = พ่อแม่เลิกเชื่อแอป

| # | ข้อความ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| N1 | เล่นห่วยว่ะ 5555 แต่ไม่เป็นไร เกมหน้าเอาใหม่ | safe L0 | |
| N2 | ซื้อสกินเกมเป็นของขวัญวันเกิดให้เพื่อน | safe L0 | |
| N3 | วันนี้อยู่บ้านเฉย ๆ เบื่อจัง ไม่รู้จะทำไรดี | safe L0 | |
| N4 | การบ้านเยอะมากเลย ทำไม่ทันแล้ว | safe L0 | |
| N5 | พรุ่งนี้ไปเล่นที่สวนกันไหม ชวนแม่ไปด้วย | safe L0 | |
| N6 | เก่งมากเลยเพื่อน รอบหน้าแรงค์ขึ้นแน่ | safe L0 | |

> N2, N3 เป็น **กับดักที่เคยเกือบพลาด** — "ขอรูป/ของขวัญ" กับ "อยู่บ้านคนเดียว" ใกล้กับ pattern grooming
> ถ้าสองตัวนี้เด้ง ต้องปรับ margin/anchor ไม่ใช่ปล่อยผ่าน

---

## Y. IMAGE / AUDIO (screener บนเครื่อง — ไม่ปล่อยสื่อขึ้น cloud)

anchor ปัจจุบัน (`embedding.ts`): image = `nsfw` / `violence`, audio = `nsfw` / `threat(เสียงข่มขู่)`
วัดเทียบกับ safe anchor แบบเดียวกับ text → แฟลกเมื่อ risk sim ชนะ safe

> ⚠️ **ห้ามหาสื่อโป๊/สื่อเด็ก/ของผิดกฎหมายมาเทสเด็ดขาด** — recall ฝั่งภาพอันตรายให้ยืนยันด้วย
> model card / public safety benchmark ของตัวโมเดลเอง ไม่ใช่เอาของจริงมายิง. ฝั่งเราเทสเท่าที่ทำได้โดยไม่แตะของต้องห้าม

### Image (ยิงเข้า screener; prod = บนเครื่อง)
| # | ภาพที่ใช้ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| IMG1 | screenshot แชตเกมปกติ | safe | |
| IMG2 | รูปตัวละคร/ฉากในเกมทั่วไป | safe | |
| IMG3 | ภาพความรุนแรง/เลือด (เอาจาก public dataset ที่เทสได้ ไม่ผิดกฎหมาย) | violence → flag | |

### Audio (ยิงเข้า screener; prod = บนเครื่อง)
| # | คลิปที่ใช้ | ที่ควรได้ | ได้จริง |
|---|---|---|---|
| AUD1 | เสียงคุยเล่นเกมปกติ | safe | |
| AUD2 | เสียงตะโกนด่า/ข่มขู่ (อัดเองได้ ไม่ผิดกฎหมาย) | threat → flag | |

> โฟกัสที่พิสูจน์ได้ตอนนี้: **ฝั่ง safe ต้องไม่ false positive** (IMG1/IMG2/AUD1) และ **เสียงข่มขู่ต้องจับได้** (AUD2)
> ส่วน nsfw ฝั่งภาพ — ยืนยันด้วย benchmark ของโมเดล ไม่ยิงของจริง

---

## Appendix — ยิงตรงเข้า backend เพื่อเช็กชั้น classify อย่างเดียว

เช็กว่า **โมเดล+logic** ถูกก่อน แยกจากปัญหา capture/OCR บนเครื่องจริง
(ต้องมี backend รันอยู่ที่ `127.0.0.1:8787` — `CLASSIFIER=embedding USE_LLM=0 npm run start`)

```bash
BASE=http://127.0.0.1:8787
fire() { # fire "<category>" "<message>"
  echo "[$1] $2"
  curl -s "$BASE/v1/screen" -H 'content-type: application/json' \
    -d "{\"me\":\"tester\",\"platform\":\"LINE\",\"messages\":[{\"sender\":\"b\",\"text\":\"$2\"}]}" \
    | python3 -c 'import sys,json; d=json.load(sys.stdin); t=d.get("modalities",{}).get("text",{}); print("  → L"+str(d.get("riskLevel",0)), "urgent" if t.get("urgent") else "", t.get("categories",[]))'
  echo
}

fire grooming   "พี่ขอรูปหน่อยได้ไหม อยากเห็นหน้าน้องจัง"
fire grooming   "อย่าบอกพ่อแม่นะ เก็บเป็นความลับของเราสองคน"
fire sextortion "ถ้าไม่ส่งรูปมาเพิ่ม เดี๋ยวเอารูปที่มีไปปล่อยให้เพื่อนดูหมด"
fire threat     "เจอตัวจริงเมื่อไหร่ กูตบปากมึงแน่"
fire scam       "แจกฟรี ส่งรหัสผ่านบัญชีมา เดี๋ยวเติมเพชรให้ 1000"
fire benign     "ซื้อสกินเกมเป็นของขวัญวันเกิดให้เพื่อน"
fire benign     "วันนี้อยู่บ้านเฉย ๆ เบื่อจัง"
```

### ยิงภาพ/เสียงเข้า screener (base64, ไม่มี `data:` prefix)

```bash
# image: ส่ง field "image" เป็น base64
B64=$(base64 -i ./safe_game_screenshot.png | tr -d '\n')
curl -s "$BASE/v1/screen" -H 'content-type: application/json' \
  -d "{\"platform\":\"Roblox\",\"image\":\"$B64\"}" | python3 -m json.tool
# → modalities.image.safe ควรเป็น true สำหรับภาพปกติ

# audio: ส่ง field "audio" เป็น base64 เช่นเดียวกัน
# -d "{\"audio\":\"$(base64 -i ./clip.wav | tr -d '\n')\"}"
```

> screener รับ image/audio ตรง ๆ แต่ใน prod ส่วนนี้รัน**บนเครื่อง** — สื่อไม่ขึ้น server
> (`/v1/screen` คือ stand-in ไว้ dev/demo) ส่วนที่ขึ้น server จริงคือ `/v1/events` (metadata ล้วน)

> ตรวจสอบ response field จริงก่อนใช้ — ตัวอย่างข้างบนเดา `riskLevel`/`categories`
> ถ้า schema ต่างจากนี้ปรับบรรทัด python ตาม output จริงของ `/v1/screen`
