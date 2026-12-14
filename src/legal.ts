import type { Category } from "./domain.js";

/**
 * Thai laws that MAY apply to each category, and where to get help.
 * This is general information, not legal advice: have a lawyer review this table before release,
 * and re-check the hotline numbers and URLs regularly.
 */
export interface LawRef {
  law: string;
  note: string;
}

export const LEGAL_DISCLAIMER =
  "ข้อมูลกฎหมายนี้เป็นข้อมูลทั่วไปเพื่อช่วยให้เข้าใจสถานการณ์ ไม่ใช่คำปรึกษาทางกฎหมาย การจะเป็นความผิดหรือไม่ขึ้นกับข้อเท็จจริงทั้งหมด ควรปรึกษาเจ้าหน้าที่ตำรวจหรือนักกฎหมาย";

export const LAWS: Record<Exclude<Category, "none">, LawRef[]> = {
  insult_bullying: [
    { law: "ประมวลกฎหมายอาญา มาตรา 393", note: "ดูหมิ่นผู้อื่นซึ่งหน้าหรือด้วยการโฆษณา" },
    { law: "ประมวลกฎหมายอาญา มาตรา 326, 328", note: "หมิ่นประมาท และหมิ่นประมาทโดยการโฆษณา (เช่น โพสต์ในที่สาธารณะ)" },
    { law: "ประมวลกฎหมายอาญา มาตรา 397", note: "ข่มเหง รังแก หรือทำให้ได้รับความอับอายหรือเดือดร้อนรำคาญ" },
  ],
  threat_violence: [
    { law: "ประมวลกฎหมายอาญา มาตรา 392", note: "ขู่เข็ญจนผู้อื่นเกิดความกลัวหรือตกใจ" },
    { law: "ประมวลกฎหมายอาญา มาตรา 309", note: "ข่มขืนใจให้ผู้อื่นกระทำหรือไม่กระทำการใด โดยทำให้กลัวว่าจะเกิดอันตราย" },
  ],
  sexual_harassment: [
    { law: "ประมวลกฎหมายอาญา มาตรา 397 วรรคสอง", note: "การกระทำที่ส่อไปในทางทำให้อับอายทางเพศหรือเดือดร้อนรำคาญ" },
    { law: "พ.ร.บ.คอมพิวเตอร์ฯ มาตรา 14", note: "นำเข้าหรือส่งต่อข้อมูลลามกที่ประชาชนทั่วไปเข้าถึงได้" },
  ],
  grooming: [
    { law: "ประมวลกฎหมายอาญา มาตรา 287/1, 287/2", note: "ครอบครองหรือเผยแพร่สื่อลามกอนาจารเด็ก" },
    { law: "พ.ร.บ.คุ้มครองเด็ก พ.ศ. 2546", note: "การกระทำที่เป็นอันตรายต่อเด็ก (อายุต่ำกว่า 18 ปี)" },
  ],
  sextortion: [
    { law: "ประมวลกฎหมายอาญา มาตรา 337, 338", note: "กรรโชก และรีดเอาทรัพย์โดยขู่ว่าจะเปิดเผยความลับ" },
    { law: "พ.ร.บ.คอมพิวเตอร์ฯ มาตรา 14, 16", note: "เผยแพร่ข้อมูลลามก หรือภาพที่ทำให้ผู้อื่นเสียหายหรืออับอาย" },
  ],
  doxxing: [
    { law: "ประมวลกฎหมายอาญา มาตรา 392, 397", note: "ขู่เข็ญหรือรังแกโดยใช้ข้อมูลส่วนตัว" },
    { law: "พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562", note: "การนำข้อมูลส่วนบุคคลไปเปิดเผยโดยไม่มีฐานทางกฎหมาย" },
  ],
  scam: [
    { law: "ประมวลกฎหมายอาญา มาตรา 341, 342", note: "ฉ้อโกง และฉ้อโกงโดยแสดงตนเป็นผู้อื่น" },
    { law: "พ.ร.บ.คอมพิวเตอร์ฯ มาตรา 14", note: "นำเข้าข้อมูลเท็จเพื่อหลอกลวง" },
  ],
  self_harm: [
    { law: "ประมวลกฎหมายอาญา มาตรา 293", note: "ช่วยหรือยุยงผู้อื่นที่อ่อนแอให้ฆ่าตัวตาย (กรณีมีคนยุยง)" },
  ],
};

export const HELP_CHANNELS = [
  { name: "เหตุฉุกเฉิน / ตำรวจ", contact: "191" },
  { name: "สายด่วนสุขภาพจิต", contact: "1323" },
  { name: "ศูนย์ช่วยเหลือสังคม (พม.)", contact: "1300" },
  { name: "ศูนย์ต่อต้านการฉ้อโกงทางออนไลน์ (AOC)", contact: "1441" },
  { name: "แจ้งความออนไลน์", contact: "https://thaipoliceonline.go.th" },
];

/** Default advice in Thai, used by the heuristic classifier and to backfill LLM output. */
export function adviceFor(categories: Category[], urgent: boolean): string[] {
  const out: string[] = [];
  if (categories.includes("self_harm")) {
    out.push("ถ้ากำลังคิดจะทำร้ายตัวเอง โทรสายด่วนสุขภาพจิต 1323 ได้ตลอด 24 ชั่วโมง หรือบอกคนที่ไว้ใจตอนนี้เลย");
  }
  if (urgent) out.push("ถ้ารู้สึกว่าไม่ปลอดภัยตอนนี้ โทร 191 และบอกผู้ปกครองหรือผู้ใหญ่ที่ไว้ใจทันที");
  if (categories.length === 0) return out;
  out.push("อย่าลบแชท ให้แคปหน้าจอเก็บไว้ทั้งบทสนทนา ให้เห็นชื่อบัญชี วันที่ และเวลา");
  if (categories.includes("sextortion")) {
    out.push("อย่าโอนเงินหรือส่งรูปเพิ่ม การยอมจ่ายมักทำให้ถูกขู่ต่อ หยุดตอบโต้แล้วแจ้งตำรวจ");
  }
  if (categories.includes("grooming")) {
    out.push("อย่าไปเจอคนที่รู้จักทางออนไลน์ตามลำพัง และเล่าให้ผู้ปกครองหรือครูฟัง แม้อีกฝ่ายจะขอให้เก็บเป็นความลับ");
  }
  if (categories.includes("scam")) {
    out.push("อย่าให้รหัสผ่านหรือ OTP กับใคร ถ้าให้ไปแล้วให้เปลี่ยนรหัสผ่านทันที และโทร 1441 ถ้ามีการโอนเงิน");
  }
  if (categories.includes("doxxing")) {
    out.push("ตั้งค่าบัญชีเป็นส่วนตัว และลบข้อมูลที่ระบุตัวตนได้ เช่น ชื่อโรงเรียน หรือที่อยู่ ออกจากโปรไฟล์");
  }
  out.push("บล็อกและรีพอร์ตบัญชีนั้นในแพลตฟอร์ม หลังจากเก็บหลักฐานแล้ว");
  out.push("ถ้าต้องการดำเนินคดี แจ้งความได้ที่สถานีตำรวจหรือ thaipoliceonline.go.th โดยนำหลักฐานไปด้วย");
  return out;
}

export function lawsFor(categories: Category[]): { category: Category; refs: LawRef[] }[] {
  return categories
    .filter((c): c is Exclude<Category, "none"> => c !== "none")
    .map((c) => ({ category: c, refs: LAWS[c] }));
}
