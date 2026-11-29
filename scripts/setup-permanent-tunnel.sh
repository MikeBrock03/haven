#!/usr/bin/env bash
set -euo pipefail

# Haven Permanent Zero-Rotation HTTPS Tunnel Setup
# Supports:
#   1) Free Tailscale Funnel (NO domain purchase required -> https://<mac>.<tailnet>.ts.net)
#   2) Free Named Cloudflare Tunnel (requires a domain on Cloudflare DNS -> https://haven.<yourdomain>)
#
# Usage:
#   ./scripts/setup-permanent-tunnel.sh --tailscale
#   ./scripts/setup-permanent-tunnel.sh --cloudflare haven.yourdomain.com

export PATH="/opt/homebrew/bin:/usr/local/bin:/Users/michaelbrockman/.nvm/versions/node/v21.6.1/bin:$PATH"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$REPO_ROOT/server/.env"
ENDPOINT_JSON="$REPO_ROOT/client/public/endpoint.json"
UID_NUM="$(id -u)"

update_env_key() {
  local key="$1"
  local val="$2"
  touch "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  if grep -q "^${key}=" "$ENV_FILE"; then
    sed -i '' "s|^${key}=.*|${key}=${val}|" "$ENV_FILE"
  else
    printf "\n%s=%s\n" "$key" "$val" >> "$ENV_FILE"
  fi
}

publish_permanent_url() {
  local perm_url="$1"
  local mode="$2"
  update_env_key "HAVEN_PERMANENT_URL" "$perm_url"
  update_env_key "PUBLIC_BASE_URL" "$perm_url"

  cat > "$ENDPOINT_JSON" <<EOF
{
  "apiBase": "${perm_url}",
  "mode": "${mode}",
  "updatedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF

  echo "==> Updating GitHub Actions variable HAVEN_API_BASE_URL -> ${perm_url}"
  env -u GITHUB_TOKEN -u GH_TOKEN gh variable set HAVEN_API_BASE_URL --repo MikeBrock03/haven --body "$perm_url" || true

  echo "==> Restarting launchd services com.haven.server and com.haven.tunnel..."
  launchctl kickstart -k "gui/${UID_NUM}/com.haven.server" || true
  launchctl kickstart -k "gui/${UID_NUM}/com.haven.tunnel" || true

  echo ""
  echo "✅ Permanent Haven backend URL is now active: ${perm_url}"
  echo "👉 Add this ONE permanent redirect URI to Google Cloud Console (Haven Web):"
  echo "   Authorized JavaScript origin: ${perm_url}"
  echo "   Authorized redirect URI:      ${perm_url}/api/oauth/google/callback"
}

if [[ "${1:-}" == "--tailscale" ]]; then
  if ! command -v tailscale >/dev/null 2>&1 && [[ ! -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]]; then
    echo "==> Installing Tailscale via Homebrew..."
    brew install tailscale
  fi
  TS_BIN="$(command -v tailscale || echo "/Applications/Tailscale.app/Contents/MacOS/Tailscale")"
  TS_SOCK="${HOME}/.tailscale/tailscaled.sock"
  TS_ARGS=()
  if [[ -S "$TS_SOCK" ]]; then
    TS_ARGS=("--socket=${TS_SOCK}")
  fi
  echo "==> Checking Tailscale status (sign in if prompted)..."
  "$TS_BIN" "${TS_ARGS[@]}" up --hostname=haven-mac
  TS_HOST="$("$TS_BIN" "${TS_ARGS[@]}" status --json | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log((d.Self?.DNSName||"").replace(/\.$/,""));')"
  if [[ -z "$TS_HOST" ]]; then
    echo "ERROR: Could not detect Tailscale DNS hostname. Make sure MagicDNS & Funnel are enabled in Tailscale Admin."
    exit 1
  fi
  echo "==> Enabling permanent Tailscale Funnel for https://${TS_HOST} -> 127.0.0.1:4310..."
  "$TS_BIN" "${TS_ARGS[@]}" funnel --bg 4310
  publish_permanent_url "https://${TS_HOST}" "tailscale_funnel"
  exit 0
fi

if [[ "${1:-}" == "--cloudflare" ]]; then
  HOSTNAME="${2:-}"
  if [[ -z "$HOSTNAME" ]]; then
    echo "Usage: $0 --cloudflare haven.yourdomain.com"
    exit 1
  fi
  echo "==> Step 1: Authorizing cloudflared with your Cloudflare account (select your domain in browser)..."
  cloudflared tunnel login

  TUNNEL_NAME="haven-permanent"
  if ! cloudflared tunnel list | awk '{print $2}' | grep -qx "$TUNNEL_NAME"; then
    echo "==> Step 2: Creating Named Cloudflare Tunnel '${TUNNEL_NAME}'..."
    cloudflared tunnel create "$TUNNEL_NAME"
  fi
  TUNNEL_ID="$(cloudflared tunnel list | awk -v n="$TUNNEL_NAME" '$2==n {print $1}' | head -n 1)"
  CRED_FILE="${HOME}/.cloudflared/${TUNNEL_ID}.json"

  echo "==> Step 3: Routing DNS ${HOSTNAME} -> ${TUNNEL_NAME} (${TUNNEL_ID})..."
  cloudflared tunnel route dns --overwrite-dns "$TUNNEL_NAME" "$HOSTNAME"

  cat > "${HOME}/.cloudflared/haven-config.yml" <<EOF
tunnel: ${TUNNEL_ID}
credentials-file: ${CRED_FILE}
protocol: http2

ingress:
  - hostname: ${HOSTNAME}
    service: http://127.0.0.1:4310
  - service: http_status:404
EOF

  publish_permanent_url "https://${HOSTNAME}" "named_cloudflare"
  exit 0
fi

echo "Usage:"
echo "  $0 --tailscale                     # 100% free permanent https://<mac>.<tailnet>.ts.net (NO domain needed)"
echo "  $0 --cloudflare haven.example.com  # Free permanent Named Cloudflare Tunnel (requires Cloudflare domain)"
exit 1
