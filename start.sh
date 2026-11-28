#!/usr/bin/env bash
set -euo pipefail

# Prefer Node 20+/21+ if available via nvm
if [ -d "$HOME/.nvm/versions/node" ]; then
  BEST_NODE=$(ls -1 "$HOME/.nvm/versions/node" | sort -V | tail -n 1)
  if [ -n "${BEST_NODE:-}" ]; then
    export PATH="$HOME/.nvm/versions/node/$BEST_NODE/bin:$PATH"
  fi
fi

export PATH="/opt/homebrew/bin:$PATH"

# Start local Ollama automatically if installed and not already listening
if command -v ollama >/dev/null 2>&1; then
  if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    echo "Starting local Ollama open-source model server..."
    OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0 ollama serve >/tmp/haven-ollama.log 2>&1 &
    sleep 2
  fi
fi

echo "Using Node $(node -v) and npm $(npm -v)"
cd "$(dirname "$0")"
exec npm run dev
