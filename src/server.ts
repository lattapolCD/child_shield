import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { ClaudeClassifier } from "./services/classifier.js";
import { HeuristicClassifier } from "./services/heuristic.js";

// USE_LLM=0 forces the offline rules (no API calls, no cost).
const useLlm = process.env.USE_LLM !== "0";
const classifier = useLlm ? new ClaudeClassifier() : new HeuristicClassifier();
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: createApp({ classifier }).fetch, port, hostname: "127.0.0.1" }, (info) => {
  console.log(`Chat safety analyzer on http://localhost:${info.port} (classifier: ${classifier.name})`);
});
