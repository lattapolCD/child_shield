# Backend (Hono) image for the cloud-LLM (Qwen via Ollama) deployment.
FROM node:22-slim

WORKDIR /app

# Install deps first for layer caching. tsx (a devDependency) runs the TS at runtime,
# so install the full dependency set, not --omit=dev.
COPY package.json package-lock.json* ./
RUN npm ci || npm install

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787

CMD ["npm", "start"]
