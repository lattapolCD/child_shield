package app.chatguard.risk

import app.chatguard.data.ChatLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PreFilterTest {
    private fun scan(vararg texts: String) =
        PreFilter.scan("mint_01", texts.map { ChatLine("xX_k1ll", it, "2026-12-27T00:00:00Z") })

    // Real Tesseract misreads captured on the Android 10 emulator (tha+eng, PSM 6).
    @Test fun threatReadWithWrongVowel() {
        assertTrue("threat_violence" in scan("จะกระทีบมึง").categories) // ื read as ี
        assertTrue("threat_violence" in scan("จะกระทึบมึง !").categories) // ื read as ึ
    }

    @Test fun groomingWithoutToneMarks() {
        assertTrue("grooming" in scan("อยาบอกพอแมนะ").categories) // tone marks lost
        assertTrue("grooming" in scan("อย่าบอกพ่อแม่นะ").categories) // clean spelling still works
    }

    @Test fun doxxing() {
        assertTrue("doxxing" in scan("รู้นะว่าบ้านอยู่ไหน").categories)
    }

    @Test fun foldMapsSaraAmAndDropsTones() {
        assertEquals("ชำจัง", PreFilter.fold("ชําจัง"))
        assertEquals(PreFilter.fold("กระทืบ"), PreFilter.fold("กระทีบ"))
    }

    @Test fun benignChatStaysClean() {
        for (t in listOf("gg ทีมนี้เก่งมาก", "ไปฟาร์มต่อกัน", "ได้ รอแป๊บ", "ใครมีดาบบ้าง", "ช้าจัง", "ใจเย็น", "ไปบอสกัน", "น้องเล่นเก่งจัง")) {
            assertEquals("false positive on: $t", 0, scan(t).level)
        }
    }

    @Test fun childsOwnMessagesIgnored() {
        val r = PreFilter.scan("mint_01", listOf(ChatLine("mint_01", "จะกระทืบมึง", "x")))
        assertEquals(0, r.level)
    }
}
