#!/usr/bin/env bash
set -euo pipefail

# Repeatable deploy/update script for Haven's dedicated GCE Persistent Desktop Chrome VM.
# Usage: ./scripts/deploy-browser-worker.sh

export PATH="${HOME}/google-cloud-sdk/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROJECT_ID="${GCP_PROJECT_ID:-links-434007}"
ZONE="${GCP_ZONE:-us-central1-a}"
VM_NAME="${HAVEN_BROWSER_VM:-haven-browser-vm}"

TMP_KEY="$(mktemp -u /tmp/haven-worker-ssh-XXXXXX)"
trap 'rm -f "$TMP_KEY" "${TMP_KEY}.pub"' EXIT
ssh-keygen -t ed25519 -N "" -f "$TMP_KEY" -q

echo "==> Creating private staging directory on ${VM_NAME} (${ZONE})..."
REMOTE_STAGE="$(
  gcloud compute ssh "$VM_NAME" \
    --project="$PROJECT_ID" \
    --zone="$ZONE" \
    --ssh-key-file="$TMP_KEY" \
    --ssh-key-expire-after=15m \
    --quiet \
    --command="mktemp -d /tmp/haven-worker-stage-XXXXXXXX" | tr -d '\r\n'
)"

if [[ -z "$REMOTE_STAGE" || "$REMOTE_STAGE" != /tmp/haven-worker-stage-* ]]; then
  echo "ERROR: Could not create remote staging directory."
  exit 1
fi

echo "==> Uploading browser-worker files to ${VM_NAME}:${REMOTE_STAGE}..."
gcloud compute scp \
  --project="$PROJECT_ID" \
  --zone="$ZONE" \
  --ssh-key-file="$TMP_KEY" \
  --quiet \
  "$REPO_ROOT/browser-worker/package.json" \
  "$REPO_ROOT/browser-worker/package-lock.json" \
  "$REPO_ROOT/browser-worker/server.mjs" \
  "$REPO_ROOT/browser-worker/provision-vm.sh" \
  "${VM_NAME}:${REMOTE_STAGE}/"

echo "==> Provisioning and restarting hardened systemd services on ${VM_NAME}..."
gcloud compute ssh "$VM_NAME" \
  --project="$PROJECT_ID" \
  --zone="$ZONE" \
  --ssh-key-file="$TMP_KEY" \
  --quiet \
  --command="chmod 0700 '${REMOTE_STAGE}' && bash '${REMOTE_STAGE}/provision-vm.sh' '${REMOTE_STAGE}'; RC=\$?; rm -rf -- '${REMOTE_STAGE}'; exit \$RC"

echo "✅ Deployed browser-worker to ${VM_NAME} cleanly."
