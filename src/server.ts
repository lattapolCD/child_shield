import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { ClaudeClassifier } from "./services/classifier.js";
import { HeuristicClassifier } from "./services/heuristic.js";
import { ClaudeVisionTranscriber } from "./services/vision.js";

// USE_LLM=0 forces the offline rules (no API calls, no cost). Image analysis needs Claude,
// so /v1/analyze-image is only enabled when the LLM is on.
const useLlm = process.env.USE_LLM !== "0";
const classifier = useLlm ? new ClaudeClassifier() : new HeuristicClassifier();
const transcriber = useLlm ? new ClaudeVisionTranscriber() : undefined;
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: createApp({ classifier, transcriber }).fetch, port, hostname: "127.0.0.1" }, (info) => {
  console.log(
    `Chat safety analyzer on http://localhost:${info.port} ` +
      `(classifier: ${classifier.name}, image analysis: ${transcriber ? "on" : "off"})`,
  );
});
