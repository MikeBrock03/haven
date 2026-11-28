# Haven — Privacy-First Architecture & Production Blueprint

## 1. Ephemeral Linux VM vs. Dedicated User-Owned VM on GCP

Choosing between a pure ephemeral VM and a dedicated always-on VM per user is the single biggest cost + security decision for a paid consumer browser agent.

| Dimension | Pure Ephemeral VM | Always-On Dedicated User VM | **Hybrid Confidential Pod (Recommended)** |
|---|---|---|---|
| **How it works** | Fresh VM per task, wiped completely on finish | 1 persistent GCP VM running 24/7 per subscriber | Fresh **GCP Confidential VM (AMD SEV-SNP)** boots on-demand; mounts user's **E2EE profile blob** in RAM (`tmpfs`), re-encrypts & shreds VM after 5 min idle |
| **Monthly GCP Cost / User** | ~$0.40/mo | $28 – $55/mo (breaks consumer SaaS margins) | **~$0.85 – $1.60/mo** (great margins at $19–$29/mo subscription!) |
| **Everyday UX (Logins & 2FA)** | Painful — users re-solve 2FA on every single task | Smooth — stays logged in | **Smooth** — session cookies survive inside user's encrypted blob |
| **Security & Zero-Knowledge** | Very strong | Weakest — 24/7 online attack surface + operator can snapshot disk | **Strongest** — hardware-encrypted RAM (SEV-SNP), zero disk persistence, client-passkey-wrapped vault so even you as operator cannot read secrets |

### Why Hybrid Confidential Pod Wins for a Paid Product
1. **Unit Economics**: Average consumer users actively run browser tasks 15–45 minutes per month. Paying per-second for warm-pooled ephemeral workers costs under $1/user/month instead of $35+/user/month for idle VMs.
2. **True User Ownership**: Each subscriber's cookies, bookmarks, and credentials live inside a single **AES-256-GCM encrypted bundle** wrapped by their device passkey (WebAuthn PRF) / recovery key. The ephemeral Confidential VM only receives a scoped decryption token while the user is actively chatting — and destroys RAM on idle timeout or tap of **Shred VM**.
3. **Zero-Trust Credential Isolation (`vault-broker`)**: Just like Meta Muse's `authd` + Sentinel architecture, the AI model **never sees raw passwords, card numbers, or emails**. It only sees symbolic references (`vault://sfo_parking_profile`) and emits `fill_vault(...)`. The local VM broker verifies **domain pinning** (blocking prompt-injection exfiltration to fake domains) and types the secret straight into Chromium memory.

---

## 2. Open-Source Model Privacy Strategy (No Third-Party Closed AI APIs)

Haven uses **open-source models exclusively** — even when an open-source model has no built-in live web access, Haven pairs it with its on-demand disappearing browser whenever live info or real website actions are needed.

| Engine Option | Privacy Guarantee | Best Use Case | Cost Profile |
|---|---|---|---|
| **Local On-Device Open-Source (Ollama)** | **100% Local** — chats & browsing context never leave the user's Mac/PC | Immediate local prototype & privacy power users (`qwen2.5:7b`, `qwen2.5-vl:7b`, `gemma3:4b`) | $0 API cost |
| **Self-Hosted Open-Weights on Private GCP VPC** (`Qwen2.5-VL` / `Gemma 3` / `Llama` via vLLM) | **Zero Third-Party Egress** — full control inside your own private VPC with zero prompt logging | Paid consumer subscription launch | Fixed GPU pool (~$0.002–$0.008/task at scale) |

---

## 3. Running Locally & Scaling to GCP

1. **Local Apple Silicon / Linux (Already Ready!)**
   - `./start.sh` automatically starts local `ollama serve` (if not already running) and launches Haven (`qwen2.5:7b`).
   - To try a vision-capable open-source model: `ollama pull qwen2.5-vl:7b` (or `ollama pull gemma3:4b`), then select it inside **Haven Info → Model**.

2. **Production Deployment on GCP**
   - Enable Compute Engine API, Confidential Computing, Cloud KMS, and Cloud Storage in your GCP project.
   - Build the rootless browser worker: `docker build -f infra/Dockerfile.vm -t haven-vm .`
   - Deploy `infra/gcp-confidential-vm.tf` via Terraform and point **Haven Info → Model → Private Open-Source Cloud** at your internal vLLM endpoint.
