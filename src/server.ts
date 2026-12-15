import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { ClaudeClassifier } from "./services/classifier.js";
import { HeuristicClassifier } from "./services/heuristic.js";
import { TesseractTranscriber } from "./services/ocr.js";
import { ClaudeVisionTranscriber } from "./services/vision.js";

// USE_LLM=0 forces the offline rules for text (no API calls, no cost).
const useLlm = process.env.USE_LLM !== "0";
const classifier = useLlm ? new ClaudeClassifier() : new HeuristicClassifier();

// IMAGE_OCR picks how /v1/analyze-image reads the image:
//   tesseract (default) - on-device OCR, works offline and free
//   claude              - Claude vision, best for Thai but needs credentials + cost
const imageOcr = process.env.IMAGE_OCR ?? "tesseract";
const transcriber =
  imageOcr === "claude" ? (useLlm ? new ClaudeVisionTranscriber() : undefined) : new TesseractTranscriber();
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: createApp({ classifier, transcriber }).fetch, port, hostname: "127.0.0.1" }, (info) => {
  const ocrName = transcriber ? ("name" in transcriber ? (transcriber as { name: string }).name : "claude") : "off";
  console.log(
    `Chat safety analyzer on http://localhost:${info.port} ` +
      `(text: ${classifier.name}, image OCR: ${ocrName})`,
  );
});
