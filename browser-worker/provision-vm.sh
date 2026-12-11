#!/usr/bin/env bash
set -euo pipefail

# Provision & harden Haven's dedicated Ubuntu 24.04 Desktop Chrome VM (idempotent).
# Usage: bash provision-vm.sh <staging-dir>
# Expects <staging-dir>/{server.mjs,package.json,package-lock.json} to exist.

STAGE_DIR="${1:-}"
if [[ -z "$STAGE_DIR" || ! -d "$STAGE_DIR" || ! -f "$STAGE_DIR/server.mjs" ]]; then
  echo "ERROR: Pass valid private staging directory containing server.mjs, package.json, package-lock.json."
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
NODE_VER="v22.14.0"
NODE_SHA256="69b09dba5c8dcb05c4e4273a4340db1005abeafe3927efda2bc5b249e80437ec"
NODE_DIR="/opt/node22"
WORKER_DIR="/opt/haven-browser-worker"
ENV_FILE="/etc/haven-browser-worker.env"
PROFILES_DIR="/var/lib/haven-browser/profiles"
EPHEMERAL_DIR="/run/haven-browser/ephemeral"

echo "==> 1. Creating split unprivileged OS users (haven-worker vs haven-chrome)..."
if ! id -u haven-worker >/dev/null 2>&1; then
  sudo useradd --system --no-create-home --home-dir "$WORKER_DIR" --shell /usr/sbin/nologin haven-worker
fi
if ! id -u haven-chrome >/dev/null 2>&1; then
  sudo useradd --system --create-home --home-dir /var/lib/haven-browser --shell /usr/sbin/nologin haven-chrome
fi
sudo install -d -m 0711 -o root -g root /var/lib/haven-browser
sudo install -d -m 0700 -o haven-chrome -g haven-chrome "$PROFILES_DIR"
sudo chown -R haven-chrome:haven-chrome "$PROFILES_DIR"

# RAM-backed tmpfs runtime dir for throwaway ephemeral profiles & per-session Xauthority
sudo tee /etc/tmpfiles.d/haven-browser.conf >/dev/null <<EOF
d /run/haven-browser 0711 root root -
d ${EPHEMERAL_DIR} 0700 haven-chrome haven-chrome -
EOF
sudo systemd-tmpfiles --create /etc/tmpfiles.d/haven-browser.conf

echo "==> 2. Installing Xvfb, xauth, fonts, iptables, and official Google Chrome via signed APT repo..."
sudo apt-get update -qq
sudo apt-get install -y -qq xvfb xauth wget curl gnupg ca-certificates iptables fonts-liberation fonts-noto-color-emoji >/dev/null
if ! command -v google-chrome-stable >/dev/null 2>&1; then
  sudo install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | sudo gpg --dearmor --yes -o /etc/apt/keyrings/google-chrome.gpg
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
    | sudo tee /etc/apt/sources.list.d/google-chrome.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq google-chrome-stable >/dev/null
fi

echo "==> 3. Installing verified Node.js ${NODE_VER} (SHA-256 checked)..."
if [[ ! -x "${NODE_DIR}/bin/node" ]] || ! "${NODE_DIR}/bin/node" -v | grep -q "^${NODE_VER}$"; then
  TMP_NODE="$(mktemp /tmp/node-XXXXXX.tar.xz)"
  wget -q -O "$TMP_NODE" "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-linux-x64.tar.xz"
  echo "${NODE_SHA256}  ${TMP_NODE}" | sha256sum -c - >/dev/null
  sudo rm -rf "$NODE_DIR"
  sudo mkdir -p "$NODE_DIR"
  sudo tar -xJf "$TMP_NODE" --strip-components=1 -C "$NODE_DIR"
  rm -f "$TMP_NODE"
fi

echo "==> 4. Installing managed Chrome enterprise hardening policy..."
sudo install -d -m 0755 /etc/opt/chrome/policies/managed
sudo tee /etc/opt/chrome/policies/managed/haven.json >/dev/null <<'EOF'
{
  "PasswordManagerEnabled": false,
  "AutofillCreditCardEnabled": false,
  "AutofillAddressEnabled": false,
  "DownloadRestrictions": 3,
  "ExtensionInstallBlocklist": ["*"],
  "SyncDisabled": true,
  "BrowserSignin": 0,
  "MetricsReportingEnabled": false,
  "SafeBrowsingExtendedReportingEnabled": false,
  "DefaultClipboardSetting": 2,
  "DiskCacheSize": 52428800,
  "BackgroundModeEnabled": false,
  "URLBlocklist": [
    "file://*",
    "ftp://*",
    "filesystem:*"
  ]
}
EOF
sudo chmod 0644 /etc/opt/chrome/policies/managed/haven.json

echo "==> 5. Installing locked-down root-owned launch/control helpers & strict sudoers..."
sudo tee /usr/local/sbin/haven-xvfb-launch >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
DISPLAY_NUM="${1:-}"
WIDTH="${2:-}"
HEIGHT="${3:-}"
XRUN_NAME="${4:-}"

[[ "$DISPLAY_NUM" =~ ^[0-9]{2,3}$ ]] && (( DISPLAY_NUM >= 50 && DISPLAY_NUM <= 299 )) || exit 2
[[ "$WIDTH" =~ ^[0-9]{3,4}$ ]] && (( WIDTH >= 360 && WIDTH <= 1920 )) || exit 2
[[ "$HEIGHT" =~ ^[0-9]{3,4}$ ]] && (( HEIGHT >= 500 && HEIGHT <= 1200 )) || exit 2
[[ "$XRUN_NAME" =~ ^xvfb-sess-[a-f0-9]{16,32}$ ]] || exit 2

XRUN_DIR="/run/haven-browser/ephemeral/${XRUN_NAME}"
mkdir -p "$XRUN_DIR"
chmod 0700 "$XRUN_DIR"
XAUTH_FILE="${XRUN_DIR}/Xauthority"
PID_FILE="${XRUN_DIR}/xvfb.pid"

COOKIE="$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
rm -f "$XAUTH_FILE" "$PID_FILE"
touch "$XAUTH_FILE"
chmod 0600 "$XAUTH_FILE"
xauth -f "$XAUTH_FILE" add ":${DISPLAY_NUM}" . "$COOKIE"

exec setsid --wait /bin/bash -c 'echo $$ > "$1"; shift; exec "$@"' _ \
  "$PID_FILE" \
  /usr/bin/Xvfb ":${DISPLAY_NUM}" -screen 0 "${WIDTH}x${HEIGHT}x24" -nolisten tcp -auth "$XAUTH_FILE"
EOF
sudo chmod 0755 /usr/local/sbin/haven-xvfb-launch

sudo tee /usr/local/sbin/haven-chrome-launch >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
KIND="${1:-}"
NAME="${2:-}"
DISPLAY_NUM="${3:-}"
XRUN_NAME="${4:-}"
WIDTH="${5:-}"
HEIGHT="${6:-}"
TZ_VAL="${7:-America/Los_Angeles}"
HEADLESS="${8:-0}"
NO_SANDBOX="${9:-0}"

if [[ "$KIND" == "profiles" ]]; then
  BASE="/var/lib/haven-browser/profiles"
  [[ "$NAME" =~ ^[a-f0-9]{32}$ ]] || exit 2
elif [[ "$KIND" == "ephemeral" ]]; then
  BASE="/run/haven-browser/ephemeral"
  [[ "$NAME" =~ ^sess-[a-f0-9]{16,32}$ ]] || exit 2
else
  exit 2
fi

[[ "$DISPLAY_NUM" =~ ^[0-9]{1,3}$ ]] || exit 2
[[ "$WIDTH" =~ ^[0-9]{3,4}$ ]] && (( WIDTH >= 360 && WIDTH <= 1920 )) || exit 2
[[ "$HEIGHT" =~ ^[0-9]{3,4}$ ]] && (( HEIGHT >= 500 && HEIGHT <= 1200 )) || exit 2
[[ "$TZ_VAL" =~ ^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}$ ]] || TZ_VAL="America/Los_Angeles"

PROFILE_DIR="${BASE}/${NAME}"
mkdir -p "$PROFILE_DIR"
chmod 0700 "$PROFILE_DIR"
PID_FILE="${PROFILE_DIR}/.haven-chrome.pid"
rm -f "$PID_FILE"

ENV_ARGS=(
  "PATH=/usr/bin:/bin"
  "HOME=${PROFILE_DIR}"
  "XDG_CONFIG_HOME=${PROFILE_DIR}/.config"
  "XDG_CACHE_HOME=${PROFILE_DIR}/.cache"
  "TZ=${TZ_VAL}"
  "LANG=en_US.UTF-8"
)
if [[ "$HEADLESS" != "1" && "$DISPLAY_NUM" != "0" ]]; then
  [[ "$XRUN_NAME" =~ ^xvfb-sess-[a-f0-9]{16,32}$ ]] || exit 2
  XAUTH_FILE="/run/haven-browser/ephemeral/${XRUN_NAME}/Xauthority"
  ENV_ARGS+=("DISPLAY=:${DISPLAY_NUM}" "XAUTHORITY=${XAUTH_FILE}")
fi

CHROME_ARGS=(
  "--user-data-dir=${PROFILE_DIR}"
  "--remote-debugging-pipe"
  "--no-first-run"
  "--no-default-browser-check"
  "--no-restore-session-state"
  "--disable-session-crashed-bubble"
  "--disable-infobars"
  "--disable-dev-shm-usage"
  "--disable-background-networking"
  "--disable-sync"
  "--disable-translate"
  "--disable-features=TranslateUI"
  "--disable-blink-features=AutomationControlled"
  "--password-store=basic"
  "--use-mock-keychain"
  "--window-size=${WIDTH},${HEIGHT}"
)
if [[ "$NO_SANDBOX" == "1" ]]; then
  CHROME_ARGS+=("--no-sandbox")
fi
if [[ "$HEADLESS" == "1" ]]; then
  CHROME_ARGS+=("--headless=new")
fi
# Optional clean unauthenticated public residential/ISP egress proxy configured by host admin in
# /etc/haven-browser-proxy.conf (never CLI-injected, NEVER inline credentials — use IP-allowlisted
# public residential/ISP proxy endpoints! Note: enabling this disables osEgressGuard in server.mjs
# so Playwright keeps application-layer SSRF/WebSocket/SW filtering active!).
if [[ -f /etc/haven-browser-proxy.conf && ! -L /etc/haven-browser-proxy.conf && -r /etc/haven-browser-proxy.conf && "$(stat -c '%u' /etc/haven-browser-proxy.conf 2>/dev/null)" == "0" ]]; then
  PROXY_LINE="$(awk '!/^[[:space:]]*(#|$)/ { gsub(/[[:space:]]/, ""); print; exit }' /etc/haven-browser-proxy.conf 2>/dev/null || true)"
  if [[ -n "$PROXY_LINE" && "$PROXY_LINE" =~ ^(https?|socks5h?)://([A-Za-z0-9.-]+)(:([1-9][0-9]{0,4}))?$ ]]; then
    PROXY_HOST="$(printf '%s' "${BASH_REMATCH[2]}" | tr '[:upper:]' '[:lower:]')"
    PROXY_PORT="${BASH_REMATCH[4]:-}"
    if [[ "$PROXY_HOST" == *.* \
       && "$PROXY_HOST" != "localhost" \
       && "$PROXY_HOST" != *.localhost \
       && "$PROXY_HOST" != *.local \
       && "$PROXY_HOST" != *.internal \
       && "$PROXY_HOST" != *.home.arpa \
       && "$PROXY_HOST" != "metadata.google.internal" \
       && ! "$PROXY_HOST" =~ (^|\.)0[0-9] \
       && ! "$PROXY_HOST" =~ (^|\.)0[xX] \
       && ! "$PROXY_HOST" =~ ^(0\.|10\.|127\.|169\.254\.|192\.0\.(0|2)\.|192\.168\.|198\.(18|19)\.|198\.51\.100\.|203\.0\.113\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|172\.(1[6-9]|2[0-9]|3[01])\.|(22[4-9]|2[3-5][0-9])\.) \
       && ( -z "$PROXY_PORT" || ( $((10#$PROXY_PORT)) -ge 1 && $((10#$PROXY_PORT)) -le 65535 ) ) ]]; then
      CHROME_ARGS+=("--proxy-server=${PROXY_LINE}")
    fi
  fi
fi
CHROME_ARGS+=("about:blank")

exec setsid --wait /bin/bash -c 'echo $$ > "$1"; shift; exec "$@"' _ \
  "$PID_FILE" \
  /usr/bin/env -i "${ENV_ARGS[@]}" /usr/bin/google-chrome-stable "${CHROME_ARGS[@]}"
EOF
sudo chmod 0755 /usr/local/sbin/haven-chrome-launch

sudo tee /usr/local/sbin/haven-chrome-helper >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
CMD="${1:-}"

resolve_dir() {
  local kind="$1"
  local name="$2"
  if [[ "$kind" == "profiles" ]]; then
    [[ "$name" =~ ^[a-f0-9]{32}$ ]] || exit 2
    echo "/var/lib/haven-browser/profiles/${name}"
  elif [[ "$kind" == "ephemeral" ]]; then
    [[ "$name" =~ ^(sess|xvfb-sess)-[a-f0-9]{16,32}$ ]] || exit 2
    echo "/run/haven-browser/ephemeral/${name}"
  else
    exit 2
  fi
}

case "$CMD" in
  mkdir)
    TARGET="$(resolve_dir "${2:-}" "${3:-}")"
    mkdir -p "$TARGET"
    chmod 0700 "$TARGET"
    ;;
  clean-locks)
    TARGET="$(resolve_dir "${2:-}" "${3:-}")"
    rm -f "${TARGET}/SingletonLock" "${TARGET}/SingletonSocket" "${TARGET}/SingletonCookie"
    ;;
  wipe)
    TARGET="$(resolve_dir "${2:-}" "${3:-}")"
    rm -rf -- "$TARGET"
    ;;
  kill-chrome)
    TARGET="$(resolve_dir "${2:-}" "${3:-}")"
    SIG="${4:-TERM}"
    [[ "$SIG" == "TERM" || "$SIG" == "KILL" ]] || exit 2
    PID_FILE="${TARGET}/.haven-chrome.pid"
    if [[ -f "$PID_FILE" ]]; then
      PGID="$(tr -dc '0-9' < "$PID_FILE" | head -c 10)"
      if [[ -n "$PGID" && "$PGID" -gt 1 ]]; then
        kill "-${SIG}" -- "-${PGID}" 2>/dev/null || true
      fi
    fi
    pkill "-${SIG}" -u haven-chrome -f -- "--user-data-dir=${TARGET}" 2>/dev/null || true
    if [[ "$SIG" == "KILL" ]]; then
      rm -f "$PID_FILE"
    fi
    ;;
  kill-xvfb)
    TARGET="$(resolve_dir "ephemeral" "${2:-}")"
    SIG="${3:-TERM}"
    [[ "$SIG" == "TERM" || "$SIG" == "KILL" ]] || exit 2
    PID_FILE="${TARGET}/xvfb.pid"
    if [[ -f "$PID_FILE" ]]; then
      PGID="$(tr -dc '0-9' < "$PID_FILE" | head -c 10)"
      if [[ -n "$PGID" && "$PGID" -gt 1 ]]; then
        kill "-${SIG}" -- "-${PGID}" 2>/dev/null || true
      fi
    fi
    ;;
  prune-ephemeral)
    # Called once on worker startup before any active sessions exist: cleanly reap any orphaned
    # Chrome/Xvfb processes and stale X11 display sockets left behind by a prior hard crash/OOM!
    pkill -TERM -u haven-chrome -x Xvfb 2>/dev/null || true
    pkill -TERM -u haven-chrome -f '/opt/google/chrome/chrome' 2>/dev/null || true
    sleep 0.3
    pkill -KILL -u haven-chrome -x Xvfb 2>/dev/null || true
    pkill -KILL -u haven-chrome -f '/opt/google/chrome/chrome' 2>/dev/null || true
    find /tmp/.X11-unix -maxdepth 1 -user haven-chrome -name 'X[0-9]*' -delete 2>/dev/null || true
    find /tmp -maxdepth 1 -user haven-chrome -name '.X[0-9]*-lock' -delete 2>/dev/null || true
    if [[ -d /run/haven-browser/ephemeral ]]; then
      find /run/haven-browser/ephemeral -mindepth 1 -maxdepth 1 \( -name 'sess-*' -o -name 'xvfb-*' \) -exec rm -rf -- {} +
    fi
    ;;
  *)
    exit 2
    ;;
esac
EOF
sudo chmod 0755 /usr/local/sbin/haven-chrome-helper

sudo tee /etc/sudoers.d/haven-worker >/dev/null <<'EOF'
Defaults:haven-worker closefrom_override, !requiretty, !use_pty
haven-worker ALL=(haven-chrome) NOPASSWD: /usr/local/sbin/haven-chrome-launch, /usr/local/sbin/haven-xvfb-launch, /usr/local/sbin/haven-chrome-helper
EOF
sudo chmod 0440 /etc/sudoers.d/haven-worker
sudo visudo -cf /etc/sudoers.d/haven-worker >/dev/null

echo "==> 6. Installing OS-level SSRF egress guard (UID haven-chrome) + host INPUT guard (port 8787)..."
sudo tee /usr/local/sbin/haven-egress-guard.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

# Fail closed immediately before mutating any firewall chains
rm -f /run/haven-browser/egress-guard.active

CHROME_UID="$(id -u haven-chrome)"

# Clean up any legacy haven-browser UID jump rule from initial provisioning
if OLD_UID="$(id -u haven-browser 2>/dev/null)"; then
  while iptables -w 5 -C OUTPUT -m owner --uid-owner "$OLD_UID" -j HAVEN_CHROME_OUT 2>/dev/null; do
    iptables -w 5 -D OUTPUT -m owner --uid-owner "$OLD_UID" -j HAVEN_CHROME_OUT
  done
  while ip6tables -w 5 -C OUTPUT -m owner --uid-owner "$OLD_UID" -j HAVEN_CHROME_OUT6 2>/dev/null; do
    ip6tables -w 5 -D OUTPUT -m owner --uid-owner "$OLD_UID" -j HAVEN_CHROME_OUT6
  done
fi

# IPv4 egress filter for Chrome UID (full parity with vmManager BLOCKED_IPV4_LIST: loopback except systemd-resolved :53,
# 0.0.0.0/8, link-local/metadata, RFC1918, CGNAT, RFC2544 198.18.0.0/15, doc/test nets, multicast/reserved/broadcast)
iptables -w 5 -N HAVEN_CHROME_OUT 2>/dev/null || true
iptables -w 5 -F HAVEN_CHROME_OUT
iptables -w 5 -A HAVEN_CHROME_OUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -w 5 -A HAVEN_CHROME_OUT -d 127.0.0.53/32 -p udp --dport 53 -j ACCEPT
iptables -w 5 -A HAVEN_CHROME_OUT -d 127.0.0.53/32 -p tcp --dport 53 -j ACCEPT
iptables -w 5 -A HAVEN_CHROME_OUT -d 127.0.0.0/8 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 0.0.0.0/8 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 169.254.0.0/16 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 10.0.0.0/8 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 172.16.0.0/12 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 192.0.0.0/24 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 192.0.2.0/24 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 192.168.0.0/16 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 100.64.0.0/10 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 198.18.0.0/15 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 198.51.100.0/24 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 203.0.113.0/24 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 224.0.0.0/4 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 240.0.0.0/4 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -d 255.255.255.255/32 -j DROP
iptables -w 5 -A HAVEN_CHROME_OUT -j RETURN
while iptables -w 5 -C OUTPUT -m owner --uid-owner "$CHROME_UID" -j HAVEN_CHROME_OUT 2>/dev/null; do
  iptables -w 5 -D OUTPUT -m owner --uid-owner "$CHROME_UID" -j HAVEN_CHROME_OUT
done
iptables -w 5 -I OUTPUT 1 -m owner --uid-owner "$CHROME_UID" -j HAVEN_CHROME_OUT

# IPv6 egress filter for Chrome UID (full parity with vmManager BLOCKED_IPV6_LIST)
ip6tables -w 5 -N HAVEN_CHROME_OUT6 2>/dev/null || true
ip6tables -w 5 -F HAVEN_CHROME_OUT6
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d ::1/128 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d ::/96 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d ::ffff:0:0/96 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d 64:ff9b::/96 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d 64:ff9b:1::/48 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d 100::/64 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d fe80::/10 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d fc00::/7 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -d ff00::/8 -j DROP
ip6tables -w 5 -A HAVEN_CHROME_OUT6 -j RETURN
while ip6tables -w 5 -C OUTPUT -m owner --uid-owner "$CHROME_UID" -j HAVEN_CHROME_OUT6 2>/dev/null; do
  ip6tables -w 5 -D OUTPUT -m owner --uid-owner "$CHROME_UID" -j HAVEN_CHROME_OUT6
done
ip6tables -w 5 -I OUTPUT 1 -m owner --uid-owner "$CHROME_UID" -j HAVEN_CHROME_OUT6

# Host INPUT defense-in-depth: port 8787 accepts ONLY loopback and private VPC RFC1918 ranges
iptables -w 5 -N HAVEN_WORKER_IN 2>/dev/null || true
iptables -w 5 -F HAVEN_WORKER_IN
iptables -w 5 -A HAVEN_WORKER_IN -i lo -j ACCEPT
iptables -w 5 -A HAVEN_WORKER_IN -s 10.0.0.0/8 -j ACCEPT
iptables -w 5 -A HAVEN_WORKER_IN -s 172.16.0.0/12 -j ACCEPT
iptables -w 5 -A HAVEN_WORKER_IN -s 192.168.0.0/16 -j ACCEPT
iptables -w 5 -A HAVEN_WORKER_IN -j DROP
while iptables -w 5 -C INPUT -p tcp --dport 8787 -j HAVEN_WORKER_IN 2>/dev/null; do
  iptables -w 5 -D INPUT -p tcp --dport 8787 -j HAVEN_WORKER_IN
done
iptables -w 5 -I INPUT 1 -p tcp --dport 8787 -j HAVEN_WORKER_IN

# IPv6 INPUT defense-in-depth on port 8787 (loopback only)
ip6tables -w 5 -N HAVEN_WORKER_IN6 2>/dev/null || true
ip6tables -w 5 -F HAVEN_WORKER_IN6
ip6tables -w 5 -A HAVEN_WORKER_IN6 -i lo -j ACCEPT
ip6tables -w 5 -A HAVEN_WORKER_IN6 -j DROP
while ip6tables -w 5 -C INPUT -p tcp --dport 8787 -j HAVEN_WORKER_IN6 2>/dev/null; do
  ip6tables -w 5 -D INPUT -p tcp --dport 8787 -j HAVEN_WORKER_IN6
done
ip6tables -w 5 -I INPUT 1 -p tcp --dport 8787 -j HAVEN_WORKER_IN6

# Signal to haven-browser-worker ONLY after all IPv4 + IPv6 kernel rules succeeded
install -d -m 0711 -o root -g root /run/haven-browser
printf 'uid=%s\n' "$CHROME_UID" > /run/haven-browser/egress-guard.active
chmod 0644 /run/haven-browser/egress-guard.active
EOF
sudo chmod 0750 /usr/local/sbin/haven-egress-guard.sh

sudo tee /etc/systemd/system/haven-egress-guard.service >/dev/null <<'EOF'
[Unit]
Description=Haven Browser Worker OS-level SSRF Egress & Ingress Guard
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/haven-egress-guard.sh
ExecStop=/bin/rm -f /run/haven-browser/egress-guard.active

[Install]
WantedBy=multi-user.target
EOF

# Remove legacy shared Xvfb service if present (replaced by isolated per-session Xvfb!)
if systemctl list-unit-files | grep -q '^haven-xvfb\.service'; then
  sudo systemctl disable --now haven-xvfb.service 2>/dev/null || true
  sudo rm -f /etc/systemd/system/haven-xvfb.service
fi

echo "==> 7. Deploying browser-worker files with deterministic npm ci..."
sudo install -d -m 0755 -o haven-worker -g haven-worker "$WORKER_DIR"
sudo cp "${STAGE_DIR}/package.json" "${STAGE_DIR}/package-lock.json" "${STAGE_DIR}/server.mjs" "$WORKER_DIR/"
sudo chown -R haven-worker:haven-worker "$WORKER_DIR"
NPM_CACHE_DIR="$(mktemp -d /tmp/haven-worker-npm-XXXXXXXX)"
sudo chown haven-worker:haven-worker "$NPM_CACHE_DIR"
sudo -u haven-worker env PATH="${NODE_DIR}/bin:/usr/bin:/bin" npm_config_cache="$NPM_CACHE_DIR" npm --prefix "$WORKER_DIR" ci --omit=dev --no-audit --no-fund >/dev/null
sudo rm -rf -- "$NPM_CACHE_DIR"

echo "==> 8. Ensuring persistent worker secret in ${ENV_FILE} (owned strictly by haven-worker)..."
if ! sudo test -f "$ENV_FILE"; then
  NEW_SECRET="$("${NODE_DIR}/bin/node" -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  sudo tee "$ENV_FILE" >/dev/null <<EOF
WORKER_HOST=0.0.0.0
WORKER_PORT=8787
MAX_SESSIONS=10
HAVEN_DEFAULT_TZ=America/Los_Angeles
CHROME_RUN_AS_USER=haven-chrome
HAVEN_OS_EGRESS_GUARD=1
HAVEN_PROFILES_DIR=${PROFILES_DIR}
HAVEN_EPHEMERAL_DIR=${EPHEMERAL_DIR}
HAVEN_BROWSER_WORKER_SECRET=${NEW_SECRET}
EOF
else
  # Preserve existing secret while migrating new hardened env keys idempotently
  sudo grep -q '^CHROME_RUN_AS_USER=' "$ENV_FILE" || echo "CHROME_RUN_AS_USER=haven-chrome" | sudo tee -a "$ENV_FILE" >/dev/null
  sudo grep -q '^HAVEN_DEFAULT_TZ=' "$ENV_FILE" || echo "HAVEN_DEFAULT_TZ=America/Los_Angeles" | sudo tee -a "$ENV_FILE" >/dev/null
  sudo grep -q '^HAVEN_OS_EGRESS_GUARD=' "$ENV_FILE" || echo "HAVEN_OS_EGRESS_GUARD=1" | sudo tee -a "$ENV_FILE" >/dev/null
  if sudo grep -q '^HAVEN_EPHEMERAL_DIR=' "$ENV_FILE"; then
    sudo sed -i "s|^HAVEN_EPHEMERAL_DIR=.*|HAVEN_EPHEMERAL_DIR=${EPHEMERAL_DIR}|" "$ENV_FILE"
  else
    echo "HAVEN_EPHEMERAL_DIR=${EPHEMERAL_DIR}" | sudo tee -a "$ENV_FILE" >/dev/null
  fi
fi
sudo chown haven-worker:haven-worker "$ENV_FILE"
sudo chmod 0600 "$ENV_FILE"

echo "==> 9. Installing fail-closed systemd unit for haven-browser-worker..."
sudo tee /etc/systemd/system/haven-browser-worker.service >/dev/null <<EOF
[Unit]
Description=Haven Dedicated Persistent Desktop Chrome Worker
After=network-online.target haven-egress-guard.service
Requires=haven-egress-guard.service

[Service]
Type=simple
User=haven-worker
Group=haven-worker
WorkingDirectory=${WORKER_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${NODE_DIR}/bin/node ${WORKER_DIR}/server.mjs
Restart=always
RestartSec=2
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

echo "==> 10. Reloading systemd, starting services, and polling /healthz..."
sudo systemctl daemon-reload
sudo systemctl enable haven-egress-guard.service haven-browser-worker.service >/dev/null
sudo systemctl restart haven-egress-guard.service
sudo systemctl restart haven-browser-worker.service

HEALTH_OK=0
HZ_OUT="$(mktemp /tmp/haven-hz-XXXXXXXX)"
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8787/healthz >"$HZ_OUT" 2>/dev/null; then
    HEALTH_OK=1
    break
  fi
  sleep 0.5
done
if [[ "$HEALTH_OK" != "1" ]]; then
  rm -f "$HZ_OUT"
  echo "ERROR: haven-browser-worker failed healthz after 10s!"
  sudo journalctl -u haven-browser-worker.service -n 30 --no-pager || true
  exit 1
fi
cat "$HZ_OUT" && echo "" && rm -f "$HZ_OUT"

echo "==> 11. Verifying defense-in-depth security invariants..."
# A. haven-chrome MUST NOT be able to read worker secret
if sudo -u haven-chrome cat "$ENV_FILE" >/dev/null 2>&1; then
  echo "ERROR: haven-chrome could read ${ENV_FILE}!"
  exit 1
fi
echo "OK: haven-chrome cannot read ${ENV_FILE}"

# B. haven-chrome MUST NOT reach metadata (169.254.169.254) or worker loopback (127.0.0.1:8787)
if sudo -u haven-chrome curl -fsS --max-time 2 http://169.254.169.254/computeMetadata/v1/ >/dev/null 2>&1; then
  echo "ERROR: haven-chrome reached GCP metadata!"
  exit 1
fi
if sudo -u haven-chrome curl -fsS --max-time 2 http://127.0.0.1:8787/healthz >/dev/null 2>&1; then
  echo "ERROR: haven-chrome reached worker loopback :8787!"
  exit 1
fi
echo "OK: haven-chrome blocked from 169.254.169.254 and 127.0.0.1:8787"

# C. /healthz MUST reject spoofed Host header (DNS rebinding guard)
BAD_HOST_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: evil.example' http://127.0.0.1:8787/healthz)"
if [[ "$BAD_HOST_STATUS" != "401" ]]; then
  echo "ERROR: /healthz accepted spoofed Host header (HTTP ${BAD_HOST_STATUS})!"
  exit 1
fi
echo "OK: /healthz rejected spoofed Host header with HTTP 401"

# D. haven-chrome MUST still resolve DNS & reach public HTTPS
sudo -u haven-chrome curl -fsS --max-time 5 https://api.ipify.org?format=json && echo ""
echo "✅ Haven Browser Worker VM hardened, provisioned, and verified!"
