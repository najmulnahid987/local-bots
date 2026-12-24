# Orbit — Step 17.5.2: Live Cloud BYOK Provider Verification Report

**Date:** 2026-12-24  
**Step:** Phase 17.5.2 (`G-06` Live Cloud BYOK Provider Verification)  
**Repository Baseline:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`package.json` & `package-lock.json` `1.0.0`)  
**Packaged Target Tested:** `dist\win-unpacked\Orbit.exe` (`1.0.0`, Windows x64, `NotSigned`)  
**G-06 Disposition:** **`Blocked`** *(Packaged startup, isolated SQLite initialization, and production user-data isolation **Passed**; live cloud inference, encrypted credential verification, restart persistence, and authentication failure testing were **not completed** because no temporary cloud provider API key was provisioned/entered at the manual UI checkpoint.)*

---

## 1. Test Environment, Baseline & Artifact Integrity

- **Git State Before/After:** `main` (`7624054662815cd592f48aa041f1e4be1c0115d6`), `0` staged files, `dist/` untouched (`0` rebuilds, `0` source changes).
- **Official `dist/` Artifacts Verified Against `SHA256SUMS.txt`:**
  - `dist\Orbit-1.0.0-win-x64-setup.exe` (`170,633,956` B): `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`
  - `dist\win-unpacked\Orbit.exe` (`246,372,352` B): `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`
  - `dist\win-unpacked\resources\app.asar` (`63,440,258` B): `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`
- **Provider Key Availability Check (Boolean Presence Only):** Checked `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GOOGLE_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY`, `PERPLEXITY_API_KEY`, and `.env` — all **absent**; zero credentials were entered via UI during the interactive checkpoint, and zero synthetic/mocked keys were fabricated.

---

## 2. Passed Preparation & Isolation Checks

| Check | Result | Observed Evidence |
|---|---|---|
| **Isolated Packaged Launch** | **Passed** | Launched `dist\win-unpacked\Orbit.exe --user-data-dir="%TEMP%\orbit-g06-verify"` (`cwd = %TEMP%`, `ELECTRON_RUN_AS_NODE` unset; note launching from an Electron-hosted shell requires unsetting inherited `ELECTRON_RUN_AS_NODE=1` so Chromium/Electron runs normally). Active `4`-process tree verified and closed cleanly (`exitCode: 0`). |
| **Isolated SQLite Initialization** | **Passed** | `%TEMP%\orbit-g06-verify\database\app.sqlite` initialized and checkpointed cleanly on close (`442,368` B; verified via packaged runtime in Node mode: `schema_migrations: 20`, `provider_connections: 0`, `knowledge_bases: 0`, `bots: 0`, `knowledge_sources: 0`, `conversations: 0`, `messages: 0`). |
| **Production Data Isolation** | **Passed** | Developer `%APPDATA%\local-first-ai-workspace` remained completely untouched before launch, while running, after session exit, and after cleanup (`4,618` files, `app.sqlite` `351,080,448` B, `DBMTimeUtc: 2026-12-23T15:06:28.1186470Z`). |

---

## 3. Cloud BYOK Execution Status (Not Completed)

| Workflow Stage | Status | Reason / Observation |
|---|---|---|
| Provider & model tested | **Not completed** | Manual security checkpoint closed with `0` provider connections (`connections: []`). |
| First-boot live HTTPS inference (`Boot 1`) | **Not completed** | No valid temporary API key supplied in **Settings -> Providers**. |
| Encrypted DPAPI `.enc` & SQLite `credential_ref` check | **Not completed** | `credentials/` remained empty (`0` files) in `%TEMP%\orbit-g06-verify`. *(Prior synthetic DPAPI check `G-07` passed separately in `STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md`.)* |
| Second-boot restart persistence (`Boot 2`) | **Not completed** | Deferred pending a valid temporary API key. |
| Key revocation & auth-failure / no-Ollama-fallback test | **Not completed** | Deferred pending a valid temporary API key. |

---

## 4. Cleanup, Secret Scan & `G-06` Disposition

- **Process & Profile Cleanup:** Verified `0` running `Orbit` processes prior to cleanup, removed `%TEMP%\orbit-g06-verify` cleanly (`Test-Path -> False`), and re-verified `%APPDATA%\local-first-ai-workspace` (`4,618` files, `351,080,448` B) remained untouched.
- **Privacy & Secret Verification:** Zero API keys or `.enc` secrets entered chat, files, SQLite, logs, or reports; temporary key revocation N/A because no key was created or saved.
- **`G-06` Final Status:** **`Blocked`** — requires a user-supplied temporary BYOK cloud API key entered directly into **Settings -> Providers** to execute live HTTPS inference (`Boot 1`), DPAPI `.enc` / `credential_ref` inspection, restart reuse (`Boot 2`), and revocation-error verification.
