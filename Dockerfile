# Haven 24/7 Cloud Run Production Image (Playwright v1.65.1 Chromium + React PWA)
FROM mcr.microsoft.com/playwright:v1.65.1-noble

WORKDIR /app

# 1. Build React PWA client
COPY client/package*.json ./client/
RUN cd client && npm ci --no-audit --no-fund
COPY client/ ./client/
RUN cd client && VITE_API_BASE_URL="" npm run build

# 2. Build Node/Express + Playwright server
COPY server/package*.json ./server/
RUN cd server && npm ci --no-audit --no-fund
COPY server/ ./server/
RUN cd server && npm run build && npm prune --omit=dev

# Cloud Run listens on $PORT (default 8080) and mounts persistent encrypted GCS volume at /data
# Run as non-root pwuser (UID 1000 — matches Cloud Run GCS FUSE mount UID cleanly)
RUN mkdir -p /data && chown -R pwuser:pwuser /app /data
USER pwuser
ENV NODE_ENV=production
ENV PORT=8080
ENV HAVEN_DATA_DIR=/data
ENV OSM_PROVIDER=private_vpc
ENV OLLAMA_BASE_URL=https://api.groq.com/openai/v1
ENV OLLAMA_MODEL=qwen/qwen3.8-27b

WORKDIR /app/server
EXPOSE 8080

CMD ["node", "dist/index.js"]
