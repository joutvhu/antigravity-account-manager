# Antigravity Account Manager

A VS Code / **Antigravity IDE** extension for managing multiple Google Antigravity accounts, monitoring real-time model quotas across 4 usage buckets, detecting service locks (TOS / Appeal or identity verification blocks), and switching accounts in one click.

---

## Key Features

- **Multi-Account Management & Auto-Sync**
  - **Auto-Capture**: Automatically detects and saves the active Antigravity IDE account via `antigravityUnifiedStateSync`, the local Language Server, and the OS Credential Manager (`gemini:antigravity`).
  - **Add Account**: Connect additional Google accounts via a local loopback OAuth flow in your browser without interrupting your active IDE session.
  - **Nicknames & Filtering**: Assign custom nicknames (e.g. `Work`, `Personal #2`), filter by email/label, and sort by *Highest Quota*, *Active First*, or *Recently Used*.

- **4-Bucket Quota Monitoring & AI Credits**
  - Visual progress bars with live reset countdowns for all 4 Antigravity quota buckets:
    - `Gemini (5h)` & `Gemini (Weekly)`
    - `Claude / GPT (5h)` & `Claude / GPT (Weekly)`
  - Displays account plan tier (`tierName`) and available **AI Credits** (`GOOGLE_ONE_AI`).
  - Automatically surfaces a **Best alternative** recommendation banner when the active account drops to $\le 20\%$ quota (excluding locked or unverified accounts).

- **1-Click Account Switching**
  - Supports two switching modes:
    - **Reload Window (`reloadWindow`, default)**: Updates the OS Credential Manager (`gemini:antigravity`) + in-memory `antigravityUnifiedStateSync`, then reloads only the active IDE window (~1.5s) to respawn the `agy` Language Server without closing other windows or terminals.
    - **Full IDE Restart (`restartIde`)**: Saves open files, cleanly closes Antigravity IDE, updates `state.vscdb` (via `sql.js` + protobuf), and relaunches the IDE for full cross-window synchronization.

- **Service Lock & Appeal Detection (`Check Health`)**
  - Runs a lightweight inference probe (`v1internal:generateContent` using `gemini-2.5-flash`) to catch account restrictions that quota endpoints alone do not report:
    - `tos_violation` (**Locked • Appeal**): Service disabled for Terms of Service violation — extracts `appeal_url` (or falls back to `https://antigravity.google.com/appeal`) with a 1-click button to open the appeal page.
    - `validation_required` (**Verify Required**): Google requires interactive identity verification — extracts `validation_url` for immediate browser verification.
    - `region_restricted` (**Region Locked**): Current IP/region is unsupported.
    - `quota_exhausted` (`429`): Clearly distinguishes temporary quota exhaustion from account locks (`healthy: true`).

- **Webview UI & Status Bar**
  - Native theme-aware Activity Bar Sidebar and full-width Editor Dashboard (`Open Account Manager Tab`).
  - Status Bar item showing the active account and primary Gemini quota percentage (or `Locked` / `Verify` alert badge); clicking opens the Quick Switch picker.

---

## Installation & Development

### Prerequisites
- **Node.js** >= 20
- **Antigravity IDE** (or VS Code `^1.95.0`)

### Run in Development (Extension Development Host)

```powershell
npm install
npm run typecheck
npm run build
```

Open this folder in Antigravity IDE and press **`F5`** (configured in `.vscode/launch.json`) to launch an Extension Development Host window.

For continuous rebuilds during development:

```powershell
npm run watch
```

### Package & Install `.vsix`

```powershell
npm run package
```

This builds `dist/` and produces `antigravity-account-manager-0.1.0.vsix`. Install it in Antigravity IDE using either method:
- UI: **Extensions (`Ctrl+Shift+X`) $\rightarrow$ `...` $\rightarrow$ Install from VSIX...**
- CLI:
  ```powershell
  antigravity-ide --install-extension antigravity-account-manager-0.1.0.vsix
  ```

---

## Quick Start

1. Click the **Antigravity Accounts** icon in the left Activity Bar.
2. Click **Capture** to save your currently signed-in IDE account, or **Add Account** to sign in with additional Google accounts.
3. Click the **Refresh** icon to fetch quotas across all saved accounts.
4. Click the **Shield** icon (in the toolbar or on any account card) to probe for service locks (`https://antigravity.google.com/appeal`) or verification challenges.
5. Click **Switch** on any target account to switch and continue working (or use the **Power** icon for a full IDE restart).

---

## Configuration

| Setting | Type | Default | Description |
|---|---|---|---|
| `antigravityAccountManager.autoRefreshMinutes` | `number` | `5` | Interval (in minutes) to automatically refresh quotas for all saved accounts (`0` to disable). |
| `antigravityAccountManager.quotaCacheTtlMinutes` | `number` | `5` | How long (in minutes) cached quota snapshots remain valid across reloads (`0` to always fetch fresh). |
| `antigravityAccountManager.switchMode` | `"reloadWindow" \| "restartIde"` | `"reloadWindow"` | Strategy used when switching accounts in Antigravity IDE. |
| `antigravityAccountManager.confirmBeforeRestart` | `boolean` | `false` | Show a modal confirmation dialog before restarting the IDE when `switchMode` is `restartIde`. |
| `antigravityAccountManager.autoCaptureActiveAccount` | `boolean` | `true` | Automatically capture and save the active account whenever you sign in on the IDE. |
| `antigravityAccountManager.checkHealthOnAdd` | `boolean` | `true` | Automatically run a single inference health probe when adding or capturing a new account. |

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

---

## Architecture & Security

```text
├── src/
│   ├── extension.ts                  # Entry point, command & view registration
│   ├── shared/types.ts               # Shared TypeScript types for Extension Host & Webview UI
│   ├── services/
│   │   ├── accountManager.ts         # State coordinator, auto-capture, switch, refresh & health
│   │   ├── accountStore.ts           # Token storage (SecretStorage) & metadata cache (globalState)
│   │   ├── antigravityApi.ts         # Wrapper for vscode.antigravityUnifiedStateSync
│   │   ├── oauthService.ts           # Google OAuth loopback flow & token refresh
│   │   ├── cloudCodeQuotaService.ts  # CloudCode API 4-bucket quota parser & local LS fallback
│   │   ├── accountHealthService.ts   # Inference probe for TOS lock / verification detection
│   │   ├── osCredentialService.ts    # OS Keyring reader/writer (gemini:antigravity)
│   │   ├── ideSwitchService.ts       # Full IDE restart & state.vscdb writer (sql.js)
│   │   └── protobufUtils.ts          # Protobuf encoder/decoder for UnifiedStateSync
│   └── views/
│       ├── webviewProvider.ts        # Sidebar WebviewView & Dashboard WebviewPanel
│       └── statusBarManager.ts       # Status Bar item & markdown tooltip
├── webview/src/                      # Vanilla TypeScript UI (zero-framework, theme-aware CSS)
└── test/                             # Unit tests (node:test)
```

- **Credential Security**: `accessToken` and `refreshToken` are stored encrypted via `vscode.SecretStorage` (OS Keychain / Windows Credential Manager) and never written in plaintext to `globalState`.
- **Webview CSP**: Enforces a strict Content Security Policy with a per-render `nonce` and `webview.cspSource`; external links opened from the webview are validated to allow `https://` URLs only via `sanitizeHttpsUrl()`.

---

## Testing & Build

```powershell
node --test "test/accountHealthService.test.ts"
npm run typecheck
npm run build
```
