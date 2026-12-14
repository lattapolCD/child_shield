import {
  SEVERITY_RANK,
  type Category,
  type ChatMessage,
  type Classification,
  type Classifier,
  type Finding,
  type Severity,
} from "../domain.js";
import { adviceFor } from "../legal.js";

/**
 * Rules-only classifier: works offline and is the fallback when the LLM is unavailable.
 * It is deliberately simple (keyword patterns) and will miss sarcasm, slang it doesn't know,
 * and slow-building patterns such as grooming. Treat its output as a first pass only.
 */
interface Rule {
  category: Category;
  severity: Severity;
  pattern: RegExp;
  reason: string;
}

const RULES: Rule[] = [
  // ข่มขู่ทำร้าย
  { category: "threat_violence", severity: "high", reason: "ข้อความข่มขู่จะทำร้ายร่างกายหรือชีวิต",
    pattern: /(จะ|ไป)?(ฆ่า|ยิง|แทง|กระทืบ|ตบ|ซ้อม|เอาให้ตาย|ดักรอ|ดักตี)\s*(มึง|เธอ|แก|นาย|ให้ตาย|ถึงบ้าน)|i('ll| will) (kill|hurt|find) you|kys\b/i },
  // ฆ่าตัวตาย / ยุให้ทำร้ายตัวเอง
  { category: "self_harm", severity: "critical", reason: "มีการพูดถึงหรือยุยงให้ทำร้ายตัวเอง",
    pattern: /(ไป)?ตายซะ|ไปตายไป|ฆ่าตัวตาย|อยากตาย|kill yourself|go die/i },
  // doxxing
  { category: "doxxing", severity: "high", reason: "ขู่หรือเปิดเผยข้อมูลส่วนตัว เช่น ที่อยู่ โรงเรียน เบอร์โทร",
    pattern: /(รู้|เจอ)(นะ)?ว่า(บ้าน|โรงเรียน|อยู่)|จะ(แฉ|ปล่อย|โพสต์)(ที่อยู่|เบอร์|ข้อมูล|หน้า)|เลขบัตรประชาชน|i know where you live|dox/i },
  // sextortion
  { category: "sextortion", severity: "critical", reason: "ขู่จะเผยแพร่ภาพหรือคลิปเพื่อแลกกับเงินหรือสิ่งอื่น",
    // Condition after the threat ("แฉรูป ... ถ้าไม่โอน") or before it ("ถ้าไม่ไป จะแฉรูป"), or a bare "จะแฉรูป".
    pattern: /(ปล่อย|ส่ง|แฉ|โพสต์)(รูป|คลิป|ภาพ).{0,30}(ถ้า|ไม่งั้น|โอน|เงิน)|(ถ้า|ไม่งั้น).{0,30}(ปล่อย|แฉ|โพสต์)(รูป|คลิป|ภาพ)|จะ(ปล่อย|แฉ)(รูป|คลิป|ภาพ)|leak your (pics|nudes|photos)/i },
  // คุกคามทางเพศ / ขอรูป
  { category: "sexual_harassment", severity: "high", reason: "ขอภาพโป๊หรือพูดจาคุกคามทางเพศ",
    pattern: /(ขอ|ส่ง)(รูป|ภาพ|คลิป)(โป๊|เปลือย|ไม่ใส่เสื้อ|ในห้องน้ำ|ตอนอาบน้ำ)|send (nudes|pics)|ถอดเสื้อ(ให้ดู)?|เปิดกล้อง.{0,10}(ถอด|โชว์)/i },
  // grooming signals
  { category: "grooming", severity: "medium", reason: "สัญญาณการตีสนิทเพื่อหวังผล เช่น ขอให้เก็บเป็นความลับ ชวนไปคุยช่องทางส่วนตัว หรือนัดเจอ",
    pattern: /อย่าบอก(พ่อ|แม่|ใคร|ครู)|เป็นความลับ(ของเรา)?นะ|ไปคุย(ใน|ทาง)?(ไลน์|line|ig|ไอจี|telegram|ส่วนตัว)|อายุเท่าไหร่|อยู่บ้าน(คนเดียว)?(ไหม|มั้ย)|นัดเจอ|ออกมาเจอ|don'?t tell (your )?(mom|dad|parents|anyone)/i },
  // scam
  { category: "scam", severity: "medium", reason: "สัญญาณหลอกลวง เช่น ขอรหัส OTP ขอโอนเงิน หรือแจกของฟรีแลกกับบัญชี",
    pattern: /(ขอ|ส่ง)(รหัส|otp|พาสเวิร์ด|password)|โอน(เงิน)?(มา|ให้)ก่อน|แจก(ไอดี|เพชร|สกิน|robux|ของ)ฟรี|free (robux|skins|vbucks)|ล็อกอิน(ที่|ผ่าน)ลิงก์/i },
  // ด่าทอ / เหยียด
  { category: "insult_bullying", severity: "low", reason: "คำด่าหรือคำเหยียดหยาม",
    pattern: /ไอ้?(ควาย|สัส|สัตว์|เหี้ย|โง่|กาก|ปัญญาอ่อน)|อีดอก|อี(สัส|เหี้ย|ควาย)|(ไอ|อี)(ตุ๊ด|กะเทย|ดำ|อ้วน)|ไม่มีใครรัก|noob trash|retard|loser/i },
];

export class HeuristicClassifier implements Classifier {
  readonly name = "heuristic";

  async classify(messages: ChatMessage[], ctx: { me?: string }): Promise<Classification> {
    const findings: Finding[] = [];
    messages.forEach((msg, i) => {
      // Messages the user wrote themselves are not treated as harassment against them.
      if (ctx.me && msg.sender === ctx.me) return;
      for (const rule of RULES) {
        const m = msg.text.match(rule.pattern);
        if (m) findings.push({ category: rule.category, messageIndex: i, quote: m[0], reason: rule.reason });
      }
    });

    let severity: Severity = "none";
    for (const f of findings) {
      const rule = RULES.find((r) => r.category === f.category)!;
      if (SEVERITY_RANK[rule.severity] > SEVERITY_RANK[severity]) severity = rule.severity;
    }
    // Repeated insults from the same person look more like bullying than a one-off.
    const bullyCount = findings.filter((f) => f.category === "insult_bullying").length;
    if (bullyCount >= 3 && SEVERITY_RANK[severity] < SEVERITY_RANK.medium) severity = "medium";

    const categories = [...new Set(findings.map((f) => f.category))];
    const urgent = categories.some((c) => c === "self_harm" || c === "sextortion" || c === "threat_violence");

    return {
      isHarassment: findings.length > 0,
      severity,
      categories,
      findings,
      summary:
        findings.length === 0
          ? "ตัวกรองคำสำคัญไม่พบสัญญาณการคุกคามที่ชัดเจน แต่ตัวกรองนี้ตรวจได้แค่คำที่รู้จัก ถ้ารู้สึกไม่สบายใจ ให้เชื่อความรู้สึกตัวเองและปรึกษาคนที่ไว้ใจ"
          : `พบสัญญาณที่น่ากังวล ${findings.length} จุด (${categories.length} ประเภท) จากการตรวจด้วยคำสำคัญ`,
      advice: adviceFor(categories, urgent),
      urgent,
    };
  }
}
