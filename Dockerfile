# Haven 24/7 Cloud Run Production Image (Node 22 + Playwright Chromium + React PWA)
FROM mcr.microsoft.com/playwright:v1.48.2-noble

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
RUN mkdir -p /data
ENV NODE_ENV=production
ENV PORT=8080
ENV HAVEN_DATA_DIR=/data
ENV OSM_PROVIDER=private_vpc
ENV OLLAMA_BASE_URL=https://api.groq.com/openai/v1
ENV OLLAMA_MODEL=llama-3.3-70b-versatile

WORKDIR /app/server
EXPOSE 8080

CMD ["node", "dist/index.js"]
