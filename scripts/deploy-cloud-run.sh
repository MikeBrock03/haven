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
HAVEN_VAULT_PASSPHRASE="${HAVEN_VAULT_PASSPHRASE:-$(get_env HAVEN_VAULT_PASSPHRASE)}"

if [[ -z "$GROQ_KEY" ]]; then
  echo "ERROR: Set GROQ_API_KEY (or save GROQ_API_KEY=... in server/.env) first."
  exit 1
fi
if [[ ${#HAVEN_VAULT_PASSPHRASE} -lt 16 ]]; then
  echo "ERROR: Set HAVEN_VAULT_PASSPHRASE (>= 16 chars) in server/.env first."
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

echo "==> 4. Ensuring Artifact Registry repository & building container image..."
REPO_NAME="${ARTIFACT_REPO:-haven-repo}"
IMAGE_TAG="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO_NAME}/${SERVICE_NAME}:v$(date +%Y%m%d-%H%M%S)"

if ! gcloud artifacts repositories describe "$REPO_NAME" --project="$PROJECT_ID" --location="$REGION" >/dev/null 2>&1; then
  gcloud artifacts repositories create "$REPO_NAME" \
    --project="$PROJECT_ID" \
    --repository-format=docker \
    --location="$REGION" \
    --quiet
fi

gcloud builds submit "$REPO_ROOT" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --tag="$IMAGE_TAG" \
  --quiet

echo "==> 5. Deploying Haven to Cloud Run (${REGION}) with persistent GCS /data mount..."
# Write temporary Cloud Run Knative manifest (mode 0600, deleted immediately on exit!) so secrets never appear in shell args/history
TMP_YAML="$(mktemp)"
chmod 600 "$TMP_YAML"
trap 'rm -f "$TMP_YAML"' EXIT

EXISTING_URL="$(gcloud run services describe "$SERVICE_NAME" --project="$PROJECT_ID" --region="$REGION" --format='value(status.url)' 2>/dev/null || true)"

cat > "$TMP_YAML" <<EOF
apiVersion: serving.knative.dev/v1
kind: Service
metadata:
  name: ${SERVICE_NAME}
  annotations:
    run.googleapis.com/launch-stage: BETA
    run.googleapis.com/ingress: all
spec:
  template:
    metadata:
      annotations:
        autoscaling.knative.dev/minScale: "0"
        autoscaling.knative.dev/maxScale: "1"
        run.googleapis.com/execution-environment: gen2
        run.googleapis.com/sessionAffinity: "true"
        run.googleapis.com/startup-cpu-boost: "true"
    spec:
      containerConcurrency: 80
      timeoutSeconds: 3600
      containers:
        - image: ${IMAGE_TAG}
          ports:
            - containerPort: 8080
          resources:
            limits:
              cpu: "2"
              memory: 4Gi
          env:
            - name: NODE_ENV
              value: "production"
            - name: HAVEN_DATA_DIR
              value: "/data"
            - name: OSM_PROVIDER
              value: "private_vpc"
            - name: OLLAMA_BASE_URL
              value: "https://api.groq.com/openai/v1"
            - name: OLLAMA_MODEL
              value: "openai/gpt-oss-120b"
            - name: OSM_API_KEY
              value: "${GROQ_KEY}"
            - name: GOOGLE_CLIENT_ID
              value: "${GOOGLE_CLIENT_ID}"
            - name: GOOGLE_CLIENT_SECRET
              value: "${GOOGLE_CLIENT_SECRET}"
            - name: HAVEN_ACCESS_PIN
              value: "${HAVEN_ACCESS_PIN}"
            - name: HAVEN_SESSION_SECRET
              value: "${HAVEN_SESSION_SECRET}"
            - name: HAVEN_INVITE_CODE
              value: "${HAVEN_INVITE_CODE}"
            - name: HAVEN_VAULT_PASSPHRASE
              value: "${HAVEN_VAULT_PASSPHRASE}"
            - name: HAVEN_PERMANENT_URL
              value: "${EXISTING_URL}"
            - name: PUBLIC_BASE_URL
              value: "${EXISTING_URL}"
          volumeMounts:
            - name: haven-data
              mountPath: /data
      volumes:
        - name: haven-data
          csi:
            driver: gcsfuse.run.googleapis.com
            readOnly: false
            volumeAttributes:
              bucketName: ${BUCKET_NAME}
EOF

gcloud run services replace "$TMP_YAML" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --quiet

gcloud run services add-iam-policy-binding "$SERVICE_NAME" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --member="allUsers" \
  --role="roles/run.invoker" \
  --quiet >/dev/null

SERVICE_URL="$(gcloud run services describe "$SERVICE_NAME" --project "$PROJECT_ID" --region "$REGION" --format='value(status.url)')"
if [[ "$EXISTING_URL" != "$SERVICE_URL" && -n "$SERVICE_URL" ]]; then
  echo "==> 6. Updating HAVEN_PERMANENT_URL on Cloud Run -> ${SERVICE_URL}"
  gcloud run services update "$SERVICE_NAME" \
    --project "$PROJECT_ID" \
    --region "$REGION" \
    --update-env-vars "HAVEN_PERMANENT_URL=${SERVICE_URL},PUBLIC_BASE_URL=${SERVICE_URL}" \
    --quiet
fi

echo ""
echo "✅ Haven 24/7 Cloud Run is LIVE: ${SERVICE_URL}"
echo "Health check:"
curl -sS "${SERVICE_URL}/api/health" && echo ""
