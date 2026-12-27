# ChatGuard (Android) — แอปดูแลความปลอดภัยในแชทแบบเปิดเผย

แอปที่ **ผู้ปกครองและเด็กตั้งค่าร่วมกัน** อ่านเฉพาะการแจ้งเตือนของแอปแชทที่เลือก ส่งให้ backend
(`/v1/analyze`) ประเมินความเสี่ยง 0–3 แล้ว:

- **ระดับ 0–1** → เก็บรวมเป็นสรุปรายวัน ไม่รบกวน
- **ระดับ 2–3** → เก็บหลักฐาน → แสดงหน้าเตือนเด็กเต็มจอ นับถอยหลัง 5 วินาที (บอกว่าจะแจ้งผู้ปกครอง
  และให้เลือกเงียบ/บล็อกคนนั้นได้) → แจ้งเตือนผู้ปกครองพร้อมข้อความที่พบในกล่องข้อความในแอป

## นี่ไม่ใช่ malware / stalkerware
ต่างกันที่ความยินยอมและความโปร่งใส ซึ่งแอปนี้ยึดไว้โดยตั้งใจ:
- มีไอคอนใน launcher เห็นได้ ไม่ซ่อนตัว ถอนการติดตั้งได้
- สิทธิ์อ่านการแจ้งเตือนต้องให้ผู้ใช้เปิดเองใน **Settings → Notification access** ซึ่งระบบจะโชว์ ChatGuard ค้างไว้
- เด็กได้รับแจ้งทุกครั้งที่มีการส่งเรื่องถึงผู้ปกครอง (หน้าเตือน 5 วินาที)
- หลักฐานเก็บในเครื่อง ไม่ส่งออกไปไหนในเวอร์ชันนี้

ส่วนที่จงใจ **ไม่ทำ**: ซ่อนไอคอน, กันการถอน, หลบ Play Protect, keylogger, จับภาพหน้าจอแอปอื่น

## สองวิธีอ่านแชท
- **การแจ้งเตือน** (NotificationListener): ได้ผลกับแอป DM ที่เด้ง notification ทุกข้อความ — Discord, LINE, Messenger, Instagram DM
- **แคปจอ + OCR** (`capture/`): สำหรับ **แชทในเกม** เช่น Roblox / Free Fire / ROV ที่เกมวาดข้อความเองบนจอ
  จึงไม่มี notification และ accessibility อ่านไม่ได้ ผู้ใช้กดอนุญาตแคปจอเอง ระบบโชว์ไอคอน cast ค้างไว้
  (โปร่งใส) แล้ว OCR บนเครื่องด้วย Tesseract (ไทย+อังกฤษ) ไม่ส่งภาพออกนอกเครื่อง

## โครงสร้าง
```
app/src/main/java/app/chatguard/
  service/ChatNotificationListener.kt  อ่านการแจ้งเตือนแอปที่เลือก, บัฟเฟอร์ต่อบทสนทนา, debounce 4 วิ
  capture/ScreenCaptureService.kt      แคปจอ (MediaProjection) ทุก 6 วิ → OCR → ป้อน RiskCoordinator
  capture/OcrEngine.kt                 Tesseract บนเครื่อง (ต้องมี tha/eng.traineddata ใน assets/tessdata)
  capture/ChatTextParser.kt            แปลงข้อความ OCR เป็นบรรทัดแชท + กันส่งซ้ำ
  risk/RiskCoordinator.kt              เรียก API → รวมสรุป (0-1) หรือ เตือน+แจ้งผู้ปกครอง (2-3)
  data/AnalyzeApi.kt                   POST /v1/analyze (OkHttp)
  data/EvidenceStore.kt               เก็บ alert + หลักฐาน + สรุปรายวัน (ไฟล์ในเครื่อง)
  data/Prefs.kt, Security.kt          ตั้งค่า + แฮช PIN ผู้ปกครอง
  ui/OnboardingActivity.kt            หน้าตั้งค่า/ขอความยินยอม + เปิดสิทธิ์
  ui/WarningActivity.kt               หน้าเตือนเด็กเต็มจอ นับถอยหลัง 5 วิ (แสดงบนล็อกสกรีน)
  ui/ParentInboxActivity.kt           กล่องข้อความผู้ปกครอง (ล็อกด้วย PIN) + หลักฐาน
  Notifications.kt                     ช่องแจ้งเตือน + full-screen intent
```

## วิธีรัน
1. เปิดโฟลเดอร์ `android/` ใน Android Studio (ยังไม่มี gradle wrapper jar — Studio จะสร้างให้ หรือรัน `gradle wrapper`)
2. วางไฟล์ OCR: `app/src/main/assets/tessdata/tha.traineddata` และ `eng.traineddata` (ดู README ในโฟลเดอร์นั้น)
3. รัน backend ไว้ก่อน: ที่รากโปรเจกต์ `USE_LLM=0 npx tsx src/server.ts` (หรือแบบใช้ Claude)
4. `ANALYZE_BASE_URL` ตั้งไว้ที่ `http://10.0.2.2:8787` = เครื่อง host เมื่อมองจาก emulator
   - cleartext HTTP เปิดให้เฉพาะ dev ผ่าน `res/xml/network_security_config.xml`; โปรดักชันต้องเป็น HTTPS
5. ในแอป: กรอกชื่อเด็ก → เลือกแอป → ตั้ง PIN → บันทึก → "เปิดสิทธิ์อ่านการแจ้งเตือน"

## ลองกับเกมจริง (Roblox)
1. ใส่ traineddata ตามข้อ 2 แล้ว build ลงมือถือจริง (เกมหนัก ๆ ลื่นกว่า emulator)
2. ในแอป กด **"เปิดการอ่านแชทในเกม (แคปจอ)"** → อนุญาตการแคปจอ (จะมีไอคอน cast ค้างไว้)
3. เปิด Roblox เล่น/แชท — ทุก 6 วิระบบจะ OCR บริเวณกล่องแชท (มุมล่างซ้าย) แล้วส่งให้ backend
4. ถ้าเจอความเสี่ยง 2–3 จะเด้งหน้าเตือน 5 วิ แล้วเข้า "กล่องแจ้งเตือนผู้ปกครอง"
5. ปรับได้ถ้า OCR ไม่ตรง: ช่วงเวลา (`INTERVAL_MS`) และบริเวณ crop (`cropChatArea`) ใน `ScreenCaptureService.kt`

## ทดลอง VISION_MODE (ส่งภาพให้ Qwen-VL บน backend อ่านแทน OCR)
branch `experiment/vision-qwen-vl` เปิด `VISION_MODE` เป็นค่าเริ่มต้น: แคปทุก 250 ms ครอปกล่องแชท → เช็กว่าภาพเปลี่ยนไหม
(`FrameDiff`) → ถ้าเปลี่ยน ทำ 2 ด่าน:
- **ด่าน 1 (เป้า < 1000 ms, บนเครื่อง ไม่ใช้เน็ต):** Tesseract + `PreFilter` → เตือนเด็ก + แจ้งผู้ปกครองแบบ "กำลังยืนยัน"
- **ด่าน 2 (หลายวินาที):** ส่ง JPEG ไป `/v1/analyze-image` (`VisionCoordinator`) → ยืนยัน/ยกเลิกด่าน 1
  และจับเคสที่ OCR/regex พลาด (คำเลี่ยงเซ็นเซอร์ ฯลฯ)
ต้องวาง traineddata ใน `assets/tessdata/` (ด่าน 1 ใช้)
**โหมดนี้ส่งภาพออกนอกเครื่อง** ใช้ทดลองเท่านั้น ปิดด้วย `-Pchatguard.vision=false`

1. Mac: `ollama pull qwen3-vl:4b-instruct` แล้วรัน backend
   `IMAGE_OCR=qwen-vl-read CLASSIFIER=qwen npx tsx src/server.ts` (หรือ `IMAGE_OCR=qwen-vl`)
2. ต่อมือถือด้วย USB (เปิด USB debugging) แล้ว `adb reverse tcp:8787 tcp:8787`
3. build + ติดตั้ง: `./gradlew :app:installDebug -Pchatguard.baseUrl=http://127.0.0.1:8787`
4. เปิดแอป → "เปิดการอ่านแชทในเกม (แคปจอ)" → เล่นเกม
5. ดูผล/เวลา: `adb logcat -s ChatGuard:V`
   - `tier1 ocr+scan frame age N ms` = เวลา OCR ต่อเฟรม, `on-device alert via regex in N ms` = แคป → เตือน
   - `vision ... in N ms` = ด่าน 2 (บน Mac ราว 40–80 วิต่อภาพ)
   ระหว่างรอ ภาพใหม่จะแทนภาพเก่า ส่งทีละภาพ

> ข้อจำกัด OCR: ตัวอักษรเล็ก/โปร่ง อ่านพลาดได้ ตำแหน่งกล่องแชทต่างกันตามเกม/จอ อาจต้องจูน crop
> และการแคปจอกินแบตเตอรี่ ควรให้ผู้ใช้เปิดเฉพาะตอนเล่นเกม

> ยังไม่ได้ compile ในเครื่องนี้ (ไม่มี Android SDK) ถือเป็นโครงเริ่มต้นที่พร้อมเปิดใน Android Studio

## ยังไม่ได้ทำ (ตัดสินใจก่อนใช้จริง)
- **แจ้งผู้ปกครองข้ามเครื่อง**: ตอนนี้เป็นการแจ้งเตือนในเครื่องเดียว + กล่องข้อความล็อกด้วย PIN
  เวอร์ชันจริงควรใช้ FCM push ไปเครื่องผู้ปกครอง และจับคู่บัญชีเด็ก↔ผู้ปกครอง (ส่งหลักฐานแบบเข้ารหัส)
- **ความยินยอมของผู้เยาว์**: ออกแบบให้เด็กรับรู้และยินยอมตามวัย + บทบาทผู้ปกครองตามกฎหมาย
- **ดึงข้อความให้ครบ**: ใช้ `EXTRA_MESSAGES` (MessagingStyle) เพื่ออ่านบทสนทนาได้ครบกว่าหัวข้อ+ตัวอย่าง
- **ความแม่นยำ**: วัด precision/recall กับข้อมูลแชทไทยจริงที่ขอความยินยอมแล้ว ก่อนเชื่อเกณฑ์ 0–3
- **PDPA**: เก็บข้อมูลให้น้อยที่สุด เข้ารหัสหลักฐาน และมีนโยบายการเก็บรักษา/ลบ
- iOS ทำแบบนี้ไม่ได้ (ไม่มี NotificationListener) ต้องใช้ Screen Time API / แนวทางอื่น
