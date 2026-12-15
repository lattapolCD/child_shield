# วางไฟล์โมเดล OCR ที่นี่

โมดูลแคปจอ (OCR) ต้องการไฟล์ traineddata ของ Tesseract สองไฟล์ในโฟลเดอร์นี้:

- `tha.traineddata` — ภาษาไทย
- `eng.traineddata` — อังกฤษ

ดาวน์โหลดจาก https://github.com/tesseract-ocr/tessdata (หรือ `tessdata_best` ให้แม่นกว่าแต่ช้ากว่า)
แล้ววางไว้ในโฟลเดอร์นี้ (`app/src/main/assets/tessdata/`) ก่อน build

ไฟล์เหล่านี้ไม่ได้อยู่ใน git เพราะมีขนาดใหญ่ (หลาย MB) ถ้ายังไม่ได้วาง โมดูลแคปจอจะไม่ทำงาน
(ส่วนที่อ่านจากการแจ้งเตือนยังทำงานได้ตามปกติ) `OcrEngine.ensureReady()` จะคืนค่า false เงียบ ๆ
