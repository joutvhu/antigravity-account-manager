<p align="center">
  <img src="resources/icon.png" alt="Antigravity Account Manager" width="96" />
</p>

# Antigravity Account Manager

A VS Code / **Antigravity IDE** extension for managing multiple Google Antigravity accounts, monitoring real-time model quotas across 4 usage buckets, detecting service locks (TOS / Appeal or identity verification blocks), and switching accounts in one click.

---

## Key Features

- **Multi-Account Management & Auto-Sync**
  - **Auto-Capture**: Automatically detects and saves the active Antigravity IDE account via `antigravityUnifiedStateSync`, the local Language Server, and the OS Credential Manager (`gemini:antigravity`).
  - **Add & Import Accounts**: Connect Google accounts via a local loopback OAuth flow in your browser, import accounts from Chrome profiles, or export/import encrypted-token-free JSON backups.
  - **Workspace Binding & Nicknames**: Assign custom nicknames, bind a preferred account to a specific workspace, filter by email/label, and sort by *Highest Quota*, *Active First*, or *Recently Used*.

- **4-Bucket Quota Monitoring, Burn Rate & AI Credits**
  - Visual progress bars with live reset countdowns and burn-rate estimates for all 4 Antigravity quota buckets:
    - `Gemini (5h)` & `Gemini (Weekly)`
    - `Claude / GPT (5h)` & `Claude / GPT (Weekly)`
  - Displays account plan tier (`tierName`), available **AI Credits** (`GOOGLE_ONE_AI`), and optional active conversation context window usage in the Status Bar.
  - **Auto-Switch & Alerts**: Surfaces a **Best alternative** recommendation banner, optionally prompts or auto-switches when a watched quota bucket drops to or below the configured threshold, notifies when exhausted accounts reset, and warns on unexpected idle quota drain.

- **1-Click Account Switching**
  - Supports three switching modes (`antigravityAccountManager.switchMode`):
    - **In-Place (`inPlace`)**: Switch accounts in-place without reloading the window (falls back to `reloadWindow` if unavailable).
    - **Reload Window (`reloadWindow`, default)**: Updates the OS Credential Manager (`gemini:antigravity`) + in-memory `antigravityUnifiedStateSync`, then reloads only the active IDE window (~1.5s) to respawn the `agy` Language Server without closing other windows or terminals.
    - **Full IDE Restart (`restartIde`)**: Saves open files, cleanly closes Antigravity IDE, updates `state.vscdb` (via `sql.js` + protobuf), and relaunches the IDE for full cross-window synchronization.
  - Includes **Restore Previous Session** rollback support.

- **Service Lock & Appeal Detection (`Check Health`)**
  - Runs a lightweight inference probe (`v1internal:generateContent` using `gemini-2.5-flash`) to catch account restrictions that quota endpoints alone do not report:
    - `tos_violation` (**Locked • Appeal**): Service disabled for Terms of Service violation — extracts `appeal_url` (or falls back to `https://antigravity.google.com/appeal`) with a 1-click button to open the appeal page.
    - `validation_required` (**Verify Required**): Google requires interactive identity verification — extracts `validation_url` for immediate browser verification.
    - `region_restricted` (**Region Locked**): Current IP/region is unsupported.
    - `quota_exhausted` (`429`): Clearly distinguishes temporary quota exhaustion from account locks (`healthy: true`).

- **Webview UI, Cache Cleaner & Status Bar**
  - Native theme-aware Activity Bar Sidebar and full-width Editor Dashboard (`Open Account Manager Tab`).
  - Status Bar item showing the active account, primary Gemini quota percentage (or `Locked` / `Verify` alert badge), and optional context window usage; clicking opens the Quick Switch picker.
  - Built-in **Clean Antigravity Cache** tool to prune old brain tasks and orphan conversations while keeping the most recent ones.

---

## Installation

### From Open VSX / Extensions Marketplace
Search for **Antigravity Account Manager** (`joutvhu.antigravity-account-manager`) in the Extensions view (`Ctrl+Shift+X`) or install via CLI:

```powershell
antigravity-ide --install-extension joutvhu.antigravity-account-manager
```

### From `.vsix` Package
Download the `.vsix` from [GitHub Releases](https://github.com/joutvhu/antigravity-account-manager/releases) (or build it with `npm run package`) and install using either method:
- UI: **Extensions (`Ctrl+Shift+X`) $\rightarrow$ `...` $\rightarrow$ Install from VSIX...**
- CLI:
  ```powershell
  antigravity-ide --install-extension antigravity-account-manager-0.2.0.vsix
  ```

---

## Quick Start

1. Click the **Antigravity Accounts** icon in the left Activity Bar.
2. Click **Capture** to save your currently signed-in IDE account, or **Add Account** to sign in with additional Google accounts.
3. Click the **Refresh** icon to fetch quotas across all saved accounts.
4. Click the **Shield** icon (in the toolbar or on any account card) to probe for service locks (`https://antigravity.google.com/appeal`) or verification challenges.
5. Click **Switch** on any target account to switch and continue working (or use **Quick Switch Account...** from the Status Bar / Command Palette).

---

## Configuration

| Setting | Type | Default | Description |
|---|---|---|---|
| `antigravityAccountManager.autoRefreshMinutes` | `number` | `5` | Interval (in minutes) to automatically refresh quotas for all saved accounts (`0` to disable). |
| `antigravityAccountManager.quotaCacheTtlMinutes` | `number` | `5` | How long (in minutes) cached quota snapshots remain valid across window reloads and background checks (`0` to always fetch fresh). |
| `antigravityAccountManager.switchMode` | `"inPlace" \| "reloadWindow" \| "restartIde"` | `"reloadWindow"` | How account switching updates the running Antigravity IDE. |
| `antigravityAccountManager.autoSwitchMode` | `"off" \| "prompt" \| "auto"` | `"prompt"` | Behavior when the active account quota drops to or below the threshold. |
| `antigravityAccountManager.autoSwitchThreshold` | `number` | `5` | Quota percentage threshold (`0–50`) that triggers Auto-Switch or the switch prompt. |
| `antigravityAccountManager.autoSwitchBucket` | `"any" \| "gemini_5h" \| "gemini_weekly" \| "claude_gpt_5h" \| "claude_gpt_weekly"` | `"any"` | Which quota bucket is watched for Auto-Switch triggers. |
| `antigravityAccountManager.notifyOnQuotaReset` | `boolean` | `true` | Show a notification when an exhausted account resets back to high quota. |
| `antigravityAccountManager.enableIdleDrainWarning` | `boolean` | `true` | Warn if active account quota drops significantly while the IDE window is unfocused or idle. |
| `antigravityAccountManager.cacheKeepCount` | `number` | `5` | Number of most recently active brain tasks and orphan conversations to keep when cleaning IDE cache (`1–100`). |
| `antigravityAccountManager.showContextInStatusBar` | `boolean` | `true` | Show the active conversation's context window usage percentage in the bottom Status Bar. |
| `antigravityAccountManager.confirmBeforeRestart` | `boolean` | `false` | Show a confirmation dialog when `switchMode` is set to `restartIde`. |
| `antigravityAccountManager.autoCaptureActiveAccount` | `boolean` | `true` | Automatically capture and save the active Antigravity IDE account whenever you sign in. |
| `antigravityAccountManager.checkHealthOnAdd` | `boolean` | `true` | Automatically run an inference health probe once when adding or capturing a new account to detect service locks or verification blocks. |

---

## Commands

| Command ID | Title |
|---|---|
| `antigravityAccountManager.addAccount` | Add Google Account |
| `antigravityAccountManager.captureCurrent` | Capture Active Account |
| `antigravityAccountManager.refreshAllQuotas` | Refresh All Quotas |
| `antigravityAccountManager.checkAllHealth` | Check Account Locks & Health |
| `antigravityAccountManager.quickSwitch` | Quick Switch Account... |
| `antigravityAccountManager.openDashboard` | Open Account Manager Tab |
| `antigravityAccountManager.reloadWindow` | Reload IDE Window |
| `antigravityAccountManager.restoreRollback` | Restore Previous Session |
| `antigravityAccountManager.importChromeProfiles` | Import Accounts from Chrome Profiles... |
| `antigravityAccountManager.bindWorkspaceAccount` | Bind Account to Current Workspace... |
| `antigravityAccountManager.exportAccounts` | Export Accounts Backup (JSON) |
| `antigravityAccountManager.importAccounts` | Import Accounts Backup (JSON) |
| `antigravityAccountManager.cleanIdeCache` | Clean Antigravity Cache... |

---

## Development & Architecture

### Prerequisites
- **Node.js** >= 22
- **Antigravity IDE** (or VS Code `^1.95.0`)

### Run in Development (Extension Development Host)

```powershell
npm install
npm run typecheck
npm run build
```

Open this folder in Antigravity IDE and press **`F5`** (configured in `.vscode/launch.json`) to launch an Extension Development Host window. For continuous rebuilds during development, run `npm run watch`.

### Project Structure

```text
├── resources/                        # Extension PNG & Activity Bar SVG icons
├── src/
│   ├── extension.ts                  # Entry point, command & view registration
│   ├── shared/
│   │   ├── quotaUtils.ts             # Shared quota summary, sorting & cache helpers
│   │   └── types.ts                  # Shared TypeScript types for Extension Host & Webview UI
│   ├── services/
│   │   ├── accountHealthService.ts   # Inference probe for TOS lock / verification detection
│   │   ├── accountManager.ts         # State coordinator, auto-capture, switch, refresh & health
│   │   ├── accountStore.ts           # Token storage (SecretStorage) & metadata cache (globalState)
│   │   ├── antigravityApi.ts         # Wrapper for vscode.antigravityUnifiedStateSync
│   │   ├── backupService.ts          # JSON account metadata backup export/import
│   │   ├── burnRateService.ts        # Quota burn-rate, reset detection & idle drain analysis
│   │   ├── cacheCleanerService.ts    # Antigravity brain & conversation cache cleaner
│   │   ├── chromeImportService.ts    # Chrome profile account discovery & import
│   │   ├── cloudCodeQuotaService.ts  # CloudCode API 4-bucket quota parser & local LS fallback
│   │   ├── contextMonitorService.ts  # Active conversation context window tracker
│   │   ├── ideConfigService.ts       # Installed IDE OAuth & UserStatus payload helpers
│   │   ├── ideSwitchService.ts       # Full IDE restart & state.vscdb writer (sql.js)
│   │   ├── inPlaceSwitchService.ts   # In-place account switching without window reload
│   │   ├── leaseService.ts           # Concurrency lease lock for local operations
│   │   ├── oauthService.ts           # Google OAuth loopback flow & token refresh
│   │   ├── osCredentialService.ts    # OS Keyring reader/writer (gemini:antigravity)
│   │   ├── protobufUtils.ts          # Protobuf encoder/decoder for UnifiedStateSync
│   │   └── workspaceBindingService.ts# Per-workspace preferred account binding
│   └── views/
│       ├── statusBarManager.ts       # Status Bar item & markdown tooltip
│       └── webviewProvider.ts        # Sidebar WebviewView & Dashboard WebviewPanel
├── webview/src/                      # Vanilla TypeScript UI (zero-framework, theme-aware CSS)
└── test/                             # Unit tests (node:test)
```

- **Credential Security**: `accessToken` and `refreshToken` are stored encrypted via `vscode.SecretStorage` (OS Keychain / Windows Credential Manager) and never written in plaintext to `globalState`.
- **Webview CSP**: Enforces a strict Content Security Policy with a per-render `nonce` and `webview.cspSource`; external links opened from the webview are validated to allow `https://` URLs only via `sanitizeHttpsUrl()`.

### Testing & Packaging

```powershell
node --test "test/*.test.ts"
npm run typecheck
npm run package
```
