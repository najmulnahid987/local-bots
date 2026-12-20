# Orbit — Windows x64 Installation, Upgrade & Uninstallation Specification

**Scope:** Authoritative developer specification for Orbit's Windows x64 NSIS installer, application identity, persistent data lifecycle, credential storage, manual upgrades, uninstallation behavior, and code-signing status.  
**Authoritative Sources:** [`electron-builder.yml`](../../electron-builder.yml), [`package.json`](../../package.json), [`src/main/user-data-path.ts`](../../src/main/user-data-path.ts), [`src/main/single-instance.ts`](../../src/main/single-instance.ts), [`src/main/security/credential-vault/credential-vault.ts`](../../src/main/security/credential-vault/credential-vault.ts), [`src/main/services/backup-export-manager.ts`](../../src/main/services/backup-export-manager.ts)

---

## 1. Installation

Orbit distributes for **Windows x64** as an assisted NSIS installer configured in [`electron-builder.yml`](../../electron-builder.yml):

- **Installer Type:** Assisted NSIS wizard (`oneClick: false`).
- **Scope & Privileges:** Per-user installation (`perMachine: false`, `allowElevation: false`). Normal installation installs under the user's local profile (`%LOCALAPPDATA%\Programs\Orbit` by default) and does not require administrator privileges.
- **Directory Selection:** Users may choose a custom installation directory (`allowToChangeInstallationDirectory: true`).
- **Shortcuts:** Creates a Desktop shortcut (`createDesktopShortcut: true`) and a Start Menu shortcut (`createStartMenuShortcut: true`), both named `Orbit` (`shortcutName: Orbit`).
- **Launch Behavior:** Offers to launch Orbit on installer completion (`runAfterFinish: true`).
- **Runtime Independence:** End users require **Windows 10 or Windows 11 (x64)** only. No Node.js, npm, VS Code, Python, or developer dependencies are required; Electron embeds the application runtime, and OCR binaries (`resources/bin/tesseract/`) plus language models (`resources/tessdata/`) are bundled via `extraResources`.
- **Single-Instance Enforcement:** [`src/main/single-instance.ts`](../../src/main/single-instance.ts) calls `app.requestSingleInstanceLock()` before `app.whenReady()` and before initializing SQLite or `CredentialVault`. Launching a second instance restores, unhides, and focuses the existing `Orbit.exe` window instead of opening duplicate processes against the database.

---

## 2. Application Identity

| Identifier | Value | Source |
|---|---|---|
| **Product Name** | `Orbit` | `productName` in [`electron-builder.yml`](../../electron-builder.yml) |
| **Application ID** | `com.orbit.app` | `appId` in [`electron-builder.yml`](../../electron-builder.yml), `ORBIT_APP_ID` in [`src/main/user-data-path.ts`](../../src/main/user-data-path.ts) |
| **Windows Executable** | `Orbit.exe` | `win.executableName: Orbit` in [`electron-builder.yml`](../../electron-builder.yml) |
| **Installer Artifact** | `Orbit-<version>-win-x64-setup.exe` | `nsis.artifactName` in [`electron-builder.yml`](../../electron-builder.yml) |
| **Uninstall Display Name** | `Orbit` | `nsis.uninstallDisplayName: Orbit` in [`electron-builder.yml`](../../electron-builder.yml) |
| **Internal Package Name** | `local-first-ai-workspace` *(preserved)* | `name` in [`package.json`](../../package.json) |

---

## 3. Application Data (`userData`)

Orbit stores all persistent user data strictly outside the application installation directory. To preserve compatibility with pre-rebrand data, [`configureLegacyCompatibleUserDataPath`](../../src/main/user-data-path.ts) explicitly pins `app.setPath('userData', ...)` before `app.whenReady()` (unless overridden via `--user-data-dir` for isolated testing):

`%APPDATA%\local-first-ai-workspace`

This directory contains:

- **SQLite Database (`database/app.sqlite`, `app.sqlite-wal`, `app.sqlite-shm`):** Knowledge Bases, Bots, conversations, messages, FTS5 search index, agent runs, provider connection metadata, and `schema_migrations` (`001`–`020`).
- **Knowledge Base Documents (`documents/<kb_id>/originals/`):** Managed original document files imported into Knowledge Bases.
- **Encrypted Provider Credentials (`credentials/cred_<uuid>.enc`):** Hardware/OS-encrypted API key files managed by `CredentialVault`.
- **Application Cache (`discovered-models-cache.json`):** Cached provider model discovery metadata.
- **Temporary & Recovery Data (`temp/`):** Staging and recovery artifacts used during import/export and startup reconciliation. *(Transient OCR scratch files are written separately under `os.tmpdir()\local-first-ai-workspace-ocr` and cleaned up after each OCR job.)*

Because persistent state lives in `%APPDATA%\local-first-ai-workspace` rather than `%LOCALAPPDATA%\Programs\Orbit`, reinstalling or updating the application binaries does not delete user data.

---

## 4. Credential Storage

- **Encryption Mechanism:** API keys for cloud providers are encrypted using Electron's `safeStorage` asynchronous API (`encryptStringAsync` / `decryptStringAsync`), which delegates to **Windows DPAPI (`CryptProtectData`)** on Windows.
- **Storage Separation:** Encrypted ciphertexts are written atomically to `<userData>\credentials\cred_<uuid>.enc`. SQLite (`provider_connections`) stores only opaque `credential_ref` identifiers, never plaintext API keys.
- **Runtime Boundary:** Decrypted keys exist only ephemerally in the Main process during active provider requests and are excluded from IPC payloads, renderer memory, logs, diagnostics exports, and Knowledge Base backup `.zip` archives.
- **Portability & Scope Limitations:** Windows DPAPI keys are bound to the **current Windows user account and machine**. Copying `%APPDATA%\local-first-ai-workspace` to a different Windows user profile or a different computer does not guarantee that stored credentials can be decrypted; in those cases, provider API keys must be re-entered. DPAPI does not protect against malicious software executing under the same Windows user session.

---

## 5. Upgrade and Recovery Process

Orbit does **not** include automatic updates (`publish` / `electron-updater` are not configured). Upgrades are performed manually by running a newer `Orbit-<version>-win-x64-setup.exe` installer.

### Manual Upgrade Procedure

1. **Close Orbit** completely (verify no `Orbit.exe` process remains running).
2. **Back up important Knowledge Bases** using Orbit's Knowledge Base ZIP export feature (note: exported archives exclude API keys by design).
3. **Preserve the existing `userData` directory** (`%APPDATA%\local-first-ai-workspace`). Do not delete or manually relocate it during a normal upgrade.
4. **Run the newer Orbit installer** (`Orbit-<version>-win-x64-setup.exe`) targeting the existing installation.
5. **Launch Orbit** and allow startup initialization and idempotent SQLite schema migrations (`schema_migrations`) to complete automatically.
6. **Verify** existing Knowledge Bases, Bots, conversation histories, and provider connections.
7. **Restore from backup** via Knowledge Base ZIP import if recovery is needed (re-enter provider API keys if restoring onto a new machine or Windows user account).

### Orbit-to-Orbit Upgrades vs. Legacy Template Installations

- **Normal Orbit Updates (`com.orbit.app` -> `com.orbit.app`):** Installers sharing `appId: com.orbit.app` and `productName: Orbit` generate the same deterministic NSIS application GUID and target the same installation directory, allowing in-place application updates over `%APPDATA%\local-first-ai-workspace`.
- **First Orbit Installer vs. Legacy Template Build (`com.electron.app` -> `com.orbit.app`):** Earlier pre-Orbit development builds used `appId: com.electron.app` and `productName: local-first-ai-workspace`. Because `electron-builder` derives the Windows NSIS uninstall GUID from `appId`, `com.orbit.app` and `com.electron.app` have **different installer GUIDs and default install paths**. The first Orbit installer is **not guaranteed to upgrade or replace a legacy `com.electron.app` installation in place** and may install alongside it. If an earlier `local-first-ai-workspace` install exists, uninstall it via Windows Apps & Features (which preserves `%APPDATA%\local-first-ai-workspace` when configured with `deleteAppDataOnUninstall: false`) rather than manually deleting the `userData` folder.
- **Legacy `userData` Compatibility Path:** Orbit intentionally keeps `%APPDATA%\local-first-ai-workspace` so existing data remains accessible without migration risk. Do not manually rename or delete `%APPDATA%\local-first-ai-workspace`.

---

## 6. Uninstallation Behavior

[`electron-builder.yml`](../../electron-builder.yml) explicitly configures `deleteAppDataOnUninstall: false`.

| Action | Effect on Application Binaries & Shortcuts | Effect on `%APPDATA%\local-first-ai-workspace` |
|---|---|---|
| **Uninstalling Orbit** (Windows Apps & Features / `Uninstall Orbit.exe`) | Removes installed files (`Orbit.exe`, `resources/`, `locales/`), Start Menu & Desktop shortcuts, and the HKCU Uninstall registry entry (`Orbit`). | **Preserved.** SQLite database, Knowledge Base documents, and DPAPI-encrypted credentials remain intact. Uninstalling does **not** automatically create an export backup. |
| **Deleting `userData` Manually** | No effect on installed binaries. | **Permanently destroys** all local Knowledge Bases, documents, conversations, settings, and encrypted credentials. Users should export and verify Knowledge Base backups before manually deleting `%APPDATA%\local-first-ai-workspace`. |
| **Reinstalling Orbit** | Restores `Orbit.exe` and shortcuts. | **Reused automatically** on next launch under the same Windows user account and machine. |

---

## 7. Windows Code Signing and Microsoft Defender SmartScreen

- **Current Status:** Both `Orbit.exe` and `Orbit-<version>-win-x64-setup.exe` are **unsigned**.
- **Expected Windows Warnings:** Because no Authenticode signature is present, Windows may display Microsoft Defender SmartScreen (*"Windows protected your PC"*) or *"Unknown publisher"* prompts during installation or first launch.
- **Future Code Signing Requirements:**
  - Production public distribution requires an **Authenticode code-signing certificate** (standard or EV / Azure Trusted Signing) issued to the application publisher.
  - Signing identity, legal publisher metadata, and certificate ownership must be supplied by the publisher when ready for release distribution.
  - Future signing configuration must cover **both** the packaged application binary (`Orbit.exe` and unpacked native binaries as applicable) and the NSIS installer (`Orbit-<version>-win-x64-setup.exe`).
  - **Security Rule:** Never store `.pfx` certificates, private keys, or signing passwords/tokens in the repository or version control.
