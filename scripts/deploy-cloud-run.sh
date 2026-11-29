#!/usr/bin/env bash
set -euo pipefail

# One-command 24/7 Google Cloud Run deployment for Haven (with persistent GCS /data mount + Groq open-source LLM!)
# Usage:
#   GROQ_API_KEY="gsk_..." ./scripts/deploy-cloud-run.sh
#
# Never stores secrets in git — reads Google OAuth & Haven keys from local gitignored server/.env
# and passes them strictly as Cloud Run runtime environment variables.

export PATH="/Users/michaelbrockman/google-cloud-sdk/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$REPO_ROOT/server/.env"

PROJECT_ID="${GCP_PROJECT_ID:-links-434007}"
REGION="${GCP_REGION:-us-central1}"
SERVICE_NAME="${CLOUD_RUN_SERVICE:-haven}"
BUCKET_NAME="${GCS_DATA_BUCKET:-haven-data-${PROJECT_ID}}"

get_env() {
  local key="$1"
  grep "^${key}=" "$ENV_FILE" 2>/dev/null | head -n 1 | cut -d= -f2- | tr -d '\r'
}

GROQ_KEY="${GROQ_API_KEY:-$(get_env GROQ_API_KEY)}"
GOOGLE_CLIENT_ID="${GOOGLE_CLIENT_ID:-$(get_env GOOGLE_CLIENT_ID)}"
GOOGLE_CLIENT_SECRET="${GOOGLE_CLIENT_SECRET:-$(get_env GOOGLE_CLIENT_SECRET)}"
HAVEN_ACCESS_PIN="${HAVEN_ACCESS_PIN:-$(get_env HAVEN_ACCESS_PIN)}"
HAVEN_SESSION_SECRET="${HAVEN_SESSION_SECRET:-$(get_env HAVEN_SESSION_SECRET)}"
HAVEN_INVITE_CODE="${HAVEN_INVITE_CODE:-$(get_env HAVEN_INVITE_CODE)}"

if [[ -z "$GROQ_KEY" ]]; then
  echo "ERROR: Set GROQ_API_KEY (or save GROQ_API_KEY=... in server/.env) first."
  exit 1
fi

echo "==> 1. Enabling Cloud Run, Cloud Build, Artifact Registry, and Storage APIs..."
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com storage.googleapis.com \
  --project="$PROJECT_ID" --quiet

echo "==> 2. Ensuring persistent GCS bucket gs://${BUCKET_NAME} exists..."
if ! gcloud storage buckets describe "gs://${BUCKET_NAME}" --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${BUCKET_NAME}" \
    --project="$PROJECT_ID" \
    --location="$REGION" \
    --uniform-bucket-level-access \
    --quiet
fi

echo "==> 3. Syncing Michael's existing encrypted Haven workspace to gs://${BUCKET_NAME}/ (never overwrites newer cloud data unless missing)..."
for f in .haven-profile.enc .haven-memory.enc .haven-vault.enc .haven-sessions.enc .haven-connectors-v2.enc .haven-google-oauth.enc .haven-messages.enc .haven-vapid.json; do
  if [[ -f "$REPO_ROOT/server/$f" ]]; then
    if ! gcloud storage ls "gs://${BUCKET_NAME}/$f" >/dev/null 2>&1; then
      gcloud storage cp "$REPO_ROOT/server/$f" "gs://${BUCKET_NAME}/$f" --quiet
    fi
  fi
done

echo "==> 4. Building & deploying Haven container to Cloud Run (${REGION})..."
# Write temporary env-vars YAML (mode 0600, deleted immediately on exit!) so secrets never appear in shell args/history
TMP_ENV="$(mktemp)"
chmod 600 "$TMP_ENV"
trap 'rm -f "$TMP_ENV"' EXIT

cat > "$TMP_ENV" <<EOF
NODE_ENV: "production"
HAVEN_DATA_DIR: "/data"
OSM_PROVIDER: "private_vpc"
OLLAMA_BASE_URL: "https://api.groq.com/openai/v1"
OLLAMA_MODEL: "llama-3.3-70b-versatile"
OSM_API_KEY: "${GROQ_KEY}"
GOOGLE_CLIENT_ID: "${GOOGLE_CLIENT_ID}"
GOOGLE_CLIENT_SECRET: "${GOOGLE_CLIENT_SECRET}"
HAVEN_ACCESS_PIN: "${HAVEN_ACCESS_PIN}"
HAVEN_SESSION_SECRET: "${HAVEN_SESSION_SECRET}"
HAVEN_INVITE_CODE: "${HAVEN_INVITE_CODE}"
EOF

gcloud run deploy "$SERVICE_NAME" \
  --source "$REPO_ROOT" \
  --project "$PROJECT_ID" \
  --region "$REGION" \
  --allow-unauthenticated \
  --execution-environment gen2 \
  --memory 2Gi \
  --cpu 2 \
  --concurrency 80 \
  --timeout 3600 \
  --session-affinity \
  --min-instances 0 \
  --max-instances 1 \
  --add-volume "name=haven-data,type=cloud-storage,bucket=${BUCKET_NAME}" \
  --add-volume-mount "volume=haven-data,mount-path=/data" \
  --env-vars-file "$TMP_ENV" \
  --quiet

SERVICE_URL="$(gcloud run services describe "$SERVICE_NAME" --project "$PROJECT_ID" --region "$REGION" --format='value(status.url)')"
echo "==> 5. Updating HAVEN_PERMANENT_URL on Cloud Run -> ${SERVICE_URL}"
gcloud run services update "$SERVICE_NAME" \
  --project "$PROJECT_ID" \
  --region "$REGION" \
  --update-env-vars "HAVEN_PERMANENT_URL=${SERVICE_URL},PUBLIC_BASE_URL=${SERVICE_URL}" \
  --quiet

echo ""
echo "✅ Haven 24/7 Cloud Run is LIVE: ${SERVICE_URL}"
echo "Health check:"
curl -sS "${SERVICE_URL}/api/health" && echo ""
