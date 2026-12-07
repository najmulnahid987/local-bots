# ADR-001 (Phase 14): Ollama Local AI Provider Foundation

**Status:** Accepted (Phase 14, Step 14.1)  
**Date:** 2026-12-07  
**Scope:** Post-MVP Local AI Provider Foundation (`ollama`)  

---

## 1. Context

Orbit (formerly Local Bots) completed MVP and Phase 13 with seven cloud BYOK AI providers (`openai`, `anthropic`, `google`, `groq`, `openrouter`, `perplexity`, `xai`). Each cloud provider communicates over HTTPS with official remote endpoints and requires an OS-encrypted (`safeStorage`) API key stored via an opaque `credential_ref` (`cred_<uuidv4>`) in SQLite (`provider_connections`).

During MVP phases (`MVP_SCOPE.md` §3.5, `AGENTS.md` §14), local LLM execution was explicitly deferred to protect initial delivery scope. As an authorized post-MVP expansion (Phase 14), Orbit is introducing local inference powered by **Ollama** (`https://docs.ollama.com/api`).

Unlike cloud BYOK providers:
1. Local Ollama inference does **not** use API keys or `CredentialVault` entries.
2. Local Ollama runs over HTTP on loopback (`http://127.0.0.1:11434` by default) rather than remote HTTPS.
3. Installed models vary dynamically per user machine and can change outside Orbit (`ollama pull` / `ollama rm`).

---

## 2. Decision

### 2.1 First-Class Credential-Free Provider Registration (`ollama`)
Register `ollama` as a first-class `ProviderId` across `SUPPORTED_PROVIDERS`, `ENABLED_PROVIDERS`, `INITIAL_PROVIDERS`, `ProviderRegistry`, `ProviderManagerService`, `AiSdkAgentModelStepExecutor`, and IPC schemas, without introducing fake API keys or placeholder `CredentialVault` files.

### 2.2 Database Schema Evolution (`016_add_ollama_local_provider.sql`)
Evolve `provider_connections` via table rebuild (preserving all existing rows, indexes, and `bots.provider_connection_id` foreign keys):
- Add `ollama` to `provider_id CHECK (...)`.
- Add `auth_mode TEXT NOT NULL DEFAULT 'api_key' CHECK (auth_mode IN ('api_key', 'none'))`.
- Make `credential_ref` nullable (`UNIQUE`, allowing multiple `NULL` rows in SQLite for credential-free local connections while preserving uniqueness for all non-null cloud `cred_<uuidv4>` references).
- Add `endpoint_url TEXT` (nullable for cloud providers, populated for `ollama`).
- Enforce an asymmetric table `CHECK` constraint so:
  - `provider_id = 'ollama'` **must** have `auth_mode = 'none'` and `credential_ref IS NULL`.
  - Any cloud provider (`provider_id <> 'ollama'`) **must** have `auth_mode = 'api_key'`, non-empty `credential_ref`, and `endpoint_url IS NULL`.

### 2.3 Strictly Scoped Loopback HTTP Security Boundary
Preserve `SECURITY.md`'s HTTPS-only requirement for all external cloud providers, and grant a **narrowly scoped loopback-only HTTP exception** exclusively for `ollama`:
- `validateOllamaBaseUrl` (enforced at IPC validation, repository validation, `ProviderManagerService`, and on every `OllamaAdapter` request) permits **only** `http:` with exact hostnames `127.0.0.1`, `localhost`, or `[::1]`, valid port `1..65535` (default `11434`), root pathname (`/`), no credentials, no query string, and no fragment.
- Private LAN IPs (`10.x`, `172.16-31.x`, `192.168.x`, `169.254.x`), wildcard `0.0.0.0`, other `127.x` addresses, external domains, and HTTPS/non-HTTP schemes are rejected.
- Every `fetch` request passes `redirect: 'manual'` and explicitly rejects any `3xx` / `redirected` response (`assertNoOllamaRedirect`).

### 2.4 Direct Official Ollama REST Adapter vs. Third-Party AI SDK Packages
Inspected the installed AI SDK stack (`ai@7.0.164`, `@ai-sdk/provider@4.0.36`). Neither `@ai-sdk/openai-compatible` nor an official `@ai-sdk/ollama` package is installed, and third-party community Ollama AI SDK packages lag behind AI SDK v7 (`LanguageModelV4`) or abstract away native Ollama `/api/version`, `/api/tags`, and `/api/show` semantics.

Therefore, **Option 4 (Custom `OllamaAdapter` implementing Orbit's `ProviderAdapter` contract directly over Ollama's documented REST API)** was chosen:
- `GET /api/version` + `GET /api/tags` + `POST /api/show` for reachability, version verification, exact-tag installed model discovery, and per-model technical metadata (`sizeBytes`, `digest`, `modifiedAt`, `family`, `families`, `parameterSize`, `quantizationLevel`, `contextWindow`, `capabilities`).
- `POST /api/chat` (`stream: false` and `stream: true` NDJSON) for chat generation and streaming integrated directly with `ConversationExecutionService` and `AiSdkAgentModelStepExecutor`.
- Zero new external npm dependencies and zero AI SDK major-version upgrades.

### 2.5 Conservative Capabilities & Local-Only Privacy
- Model capabilities default conservatively (`streaming: true`, `tools: false`, `imageInput: false`, `structuredOutput: false`). `tools` and `imageInput` are enabled only when `/api/show` explicitly advertises `'tools'` or `'vision'` alongside `'completion'`.
- Requests to an `ollama` Bot stay strictly on the validated local loopback endpoint, with zero cloud routing and zero silent cloud fallback on failure.

---

## 3. Known Limitations (Step 14.1)
- Step 14.1 covers the provider foundation only. Local AI onboarding UI, binary/process detection, hardware/GPU detection, model download (`POST /api/pull`), and full Settings/Bot UI enhancements are deferred to subsequent Phase 14 steps.
- `OllamaAdapter` assumes the user already has an Ollama server running on loopback (default `http://127.0.0.1:11434`).
