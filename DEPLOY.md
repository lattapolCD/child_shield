# Deploy — cloud LLM (Qwen via Ollama)

Runs the backend with `CLASSIFIER=qwen` and Qwen served by Ollama. No API credits.
Architecture: `Android → api (Hono) → ollama (Qwen on GPU)`, with the offline heuristic
as automatic fallback if Qwen is unreachable.

## Quick start (local, CPU — good for a demo)
```bash
cp .env.example .env
docker compose up -d --build
# first run pulls the model (several GB) via the ollama-init service — watch it:
docker compose logs -f ollama-init
# test once the model is ready:
curl -s localhost:8787/v1/analyze -H 'content-type: application/json' \
  -d '{"messages":[{"sender":"x","text":"ไปคุยไลน์กันนะ อย่าบอกแม่"}]}'
```

## Production (cloud GPU)
1. Provision a GPU instance (RunPod / GCP L4 / Lambda …) with the **NVIDIA Container Toolkit**.
2. In `docker-compose.yml`, uncomment the `deploy:` GPU block under `ollama`.
3. (Optional) Use your fine-tuned model: import it into the `ollama` volume and set
   `OLLAMA_MODEL=chatguard-qwen` in `.env` (see [training/](training/README.md)).
4. `docker compose up -d --build`

## Security — read before exposing
- **Ollama has no auth.** It is intentionally NOT published to the host (no `ports:` on it).
  Never expose port `11434` publicly.
- **`api` is the only public service.** Put auth + rate limiting in front of it (reverse
  proxy / API gateway) and terminate TLS there before real traffic.
- Keep `api` and `ollama` on the same private network/host (this compose file does).

## Point the Android app at it
In `android/app/build.gradle.kts`, change `ANALYZE_BASE_URL` from `http://10.0.2.2:8787`
to your public HTTPS endpoint, then rebuild the APK.

## Notes
- Scaling: Ollama is simplest for an MVP. For higher throughput switch to vLLM
  (OpenAI-compatible) and adapt `src/services/local.ts` to its `/v1/chat/completions`.
- `IMAGE_OCR=tesseract` downloads Thai/English language data on first image request
  (needs outbound network); the text `/v1/analyze` path does not need it.
