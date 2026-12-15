import { createWorker, type Worker } from "tesseract.js";
import { parseRawChat, type ChatMessage } from "../domain.js";
import type { VisionTranscriber } from "./vision.js";

/**
 * Server-side OCR with Tesseract (tesseract.js, pure JS/WASM — no native binary to install).
 * Runs on the server with no Claude call, so /v1/analyze-image works offline and free.
 * The recognized text is then split into chat lines and sent through the normal analyzer.
 *
 * On first use tesseract.js downloads the language data (tha/eng) and caches it. To run fully
 * offline, pre-provide it via TESSERACT_LANG_PATH (a folder with tha.traineddata, eng.traineddata).
 */
export class TesseractTranscriber implements VisionTranscriber {
  readonly name = "tesseract";
  private readonly langs: string;
  private readonly langPath?: string;
  private workerPromise: Promise<Worker> | null = null;

  constructor(opts: { langs?: string; langPath?: string } = {}) {
    this.langs = opts.langs ?? process.env.TESSERACT_LANGS ?? "tha+eng";
    this.langPath = opts.langPath ?? process.env.TESSERACT_LANG_PATH;
  }

  private worker(): Promise<Worker> {
    // One lazily-created worker, reused across requests (init is expensive).
    return (this.workerPromise ??= createWorker(
      this.langs,
      undefined,
      this.langPath ? { langPath: this.langPath } : undefined,
    ));
  }

  async transcribe(base64: string, _mediaType: string): Promise<ChatMessage[]> {
    const worker = await this.worker();
    const buffer = Buffer.from(base64, "base64");
    const { data } = await worker.recognize(buffer);
    // Reuse the same "name: text" line parser the JSON endpoint uses.
    return parseRawChat(data.text ?? "").slice(0, 200);
  }

  async close(): Promise<void> {
    if (!this.workerPromise) return;
    const w = await this.workerPromise;
    await w.terminate();
    this.workerPromise = null;
  }
}
