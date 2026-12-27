import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import type { Classifier } from "./domain.js";
import { ClaudeClassifier } from "./services/classifier.js";
import { EmbeddingScreener } from "./services/embedding.js";
import { EventStore } from "./services/events.js";
import { HeuristicClassifier } from "./services/heuristic.js";
import { LocalClassifier } from "./services/local.js";
import { TesseractTranscriber } from "./services/ocr.js";
import { ClaudeVisionTranscriber } from "./services/vision.js";
import { LocalVisionClassifier, LocalVisionTranscriber } from "./services/vision-local.js";

// The embedding screener (tier 1b) is always available for /v1/screen.
const screener = new EmbeddingScreener();

// USE_LLM=0 forces the offline rules for text. CLASSIFIER picks the text engine for /v1/analyze:
//   heuristic - offline keyword rules (default when USE_LLM=0)
//   claude    - Claude API (default otherwise; needs credentials + cost)
//   qwen      - local Qwen via Ollama (no credits; needs `ollama serve`)
//   embedding - EmbeddingGemma 2 screener (no credits; needs `ollama serve` + embeddinggemma-2)
const useLlm = process.env.USE_LLM !== "0";
const provider = process.env.CLASSIFIER ?? (useLlm ? "claude" : "heuristic");
const classifier: Classifier =
  provider === "qwen"
    ? new LocalClassifier()
    : provider === "embedding"
      ? screener
      : provider === "heuristic"
        ? new HeuristicClassifier()
        : new ClaudeClassifier();

const events = new EventStore();

// IMAGE_OCR picks how /v1/analyze-image reads the image:
//   tesseract (default) - on-device OCR, works offline and free
//   claude              - Claude vision, best for Thai but needs credentials + cost
//   qwen-vl             - local Qwen-VL via Ollama: reads + judges the image in ONE call, no OCR
//                         (model: OLLAMA_VISION_MODEL, default qwen3-vl:4b-instruct). Falls back to tesseract.
//   qwen-vl-read        - local Qwen-VL only READS the image; the text CLASSIFIER judges (recommended
//                         with CLASSIFIER=qwen, the fine-tuned chatguard-qwen)
const imageOcr = process.env.IMAGE_OCR ?? "tesseract";
const transcriber =
  imageOcr === "claude"
    ? useLlm
      ? new ClaudeVisionTranscriber()
      : undefined
    : imageOcr === "qwen-vl-read"
      ? new LocalVisionTranscriber()
      : new TesseractTranscriber();
const vision = imageOcr === "qwen-vl" ? new LocalVisionClassifier() : undefined;
const port = Number(process.env.PORT ?? 8787);
// Bind to 127.0.0.1 locally; set HOST=0.0.0.0 in containers so the port is reachable.
const hostname = process.env.HOST ?? "127.0.0.1";

serve({ fetch: createApp({ classifier, transcriber, vision, screener, events }).fetch, port, hostname }, (info) => {
  const ocrName = vision ? vision.name : transcriber ? ("name" in transcriber ? (transcriber as { name: string }).name : "claude") : "off";
  console.log(
    `Chat safety analyzer on http://localhost:${info.port} ` +
      `(text: ${classifier.name}, image OCR: ${ocrName}, screener: ${screener.name})`,
  );
});
