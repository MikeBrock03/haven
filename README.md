# Haven — Private Single-DM Assistant Powered by Open-Source AI & an On-Demand Browser

Haven is a calm, consumer-first single-thread DM assistant built strictly on **open-source models** (local Ollama on Apple Silicon or your own private self-hosted vLLM/GCP VPC) paired with a **real isolated Chromium browser that only appears when a task actually needs the web**.

## Quick Start

```bash
./start.sh
```

Then open **http://localhost:5173**.

### How It Works
- **Everyday questions stay purely in chat:** Ask anything conversational (recipes, writing, advice, explanations) and the local open-source model (`qwen2.5:7b` via Ollama) replies directly in the DM — **no browser opens, no browser chrome appears**.
- **Real live web browsing on demand:** Whenever a message needs live information or action on a real website (e.g., *"What’s on Hacker News right now?"*, *"Open Y Combinator and see their latest news"*, *"Check SFO airport parking rates on flysfo.com"*), Haven quietly boots an isolated Chromium session with zero host cookies, browses the **real live internet**, streams a clean preview inline in the DM, lets you **Step in** directly anytime, and automatically wipes the session afterward.
- **100% Open-Source AI:** Zero third-party closed-model APIs. Switch between **On this Mac (Ollama)** and your own **Private Open-Source Cloud (vLLM / GCP VPC)** inside **Haven Info → Model**.
- **Sealed Credential Vault:** Domain-pinned AES-256-GCM autofill so raw passwords, plates, and card numbers never enter model context.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the **Hybrid Confidential Pod (GCP)** production blueprint and Terraform/Docker specs in `infra/`.
