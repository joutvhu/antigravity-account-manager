# Antigravity Account Manager

Extension dành cho **Antigravity IDE** (và các editor tương thích VS Code) giúp quản lý nhiều tài khoản Google Antigravity, theo dõi quota theo thời gian thực, phát hiện tài khoản bị khóa dịch vụ (TOS / Appeal hoặc yêu cầu xác minh), và chuyển đổi tài khoản chỉ với 1 lần click.

---

## Tính năng chính

- **Quản lý nhiều tài khoản & tự động đồng bộ**
  - **Auto-Capture**: Tự động phát hiện và lưu tài khoản đang đăng nhập trong Antigravity IDE (đọc từ `antigravityUnifiedStateSync`, Language Server cục bộ và OS Credential Manager `gemini:antigravity`).
  - **Add Account**: Đăng nhập thêm nhiều tài khoản Google thông qua luồng OAuth loopback cục bộ ngay trong trình duyệt mà không làm gián đoạn phiên đang dùng.
  - **Nickname & Tìm kiếm**: Đặt tên gợi nhớ cho từng tài khoản (ví dụ `Work`, `Personal #2`), lọc nhanh và sắp xếp theo *Highest Quota*, *Active First*, hoặc *Recently Used*.

- **Theo dõi Quota 4 nhóm (Buckets) & AI Credits**
  - Hiển thị trực quan tiến độ còn lại kèm thời gian đếm ngược tới lúc reset cho 4 nhóm chuẩn:
    - `Gemini (5h)` & `Gemini (Weekly)`
    - `Claude / GPT (5h)` & `Claude / GPT (Weekly)`
  - Hiển thị gói tài khoản (`tierName`) và số **AI Credits** (`GOOGLE_ONE_AI`) nếu có.
  - Tự động gợi ý **Best alternative** khi tài khoản đang dùng giảm xuống $\le 20\%$ quota (tự loại bỏ các tài khoản đang bị khóa/cần xác minh).

- **Chuyển tài khoản nhanh (1-Click Switch)**
  - Hỗ trợ 2 chế độ:
    - **Reload Window (`reloadWindow`, mặc định)**: Cập nhật OS Credential Manager (`gemini:antigravity`) + `antigravityUnifiedStateSync` trong RAM và reload cửa sổ hiện tại (~1.5 giây) để khởi động lại `agy` Language Server mà không đóng các cửa sổ/terminal khác.
    - **Full IDE Restart (`restartIde`)**: Lưu workspace, đóng IDE sạch sẽ, cập nhật `state.vscdb` (via `sql.js` + protobuf) và tự mở lại IDE để đồng bộ toàn bộ các cửa sổ.

- **Kiểm tra khóa dịch vụ & Appeal (`Check Health`)**
  - Thực hiện inference probe tối thiểu (`v1internal:generateContent` với `gemini-2.5-flash`) để phát hiện các trạng thái mà API quota thông thường không báo:
    - `tos_violation` (**Locked • Appeal**): Tài khoản bị đình chỉ dịch vụ — trích xuất trực tiếp `appeal_url` (hoặc fallback `https://antigravity.google.com/appeal`) kèm nút mở nhanh trình duyệt.
    - `validation_required` (**Verify Required**): Yêu cầu xác minh danh tính Google — trích xuất `validation_url` để xác minh ngay.
    - `region_restricted` (**Region Locked**): Bị giới hạn khu vực/IP.
    - `quota_exhausted` (`429`): Phân biệt rõ hết quota tạm thời với khóa tài khoản (`healthy: true`).

- **Giao diện React & Status Bar**
  - Activity Bar Sidebar + Editor Dashboard Tab đầy đủ (`Open Account Manager Tab`).
  - Status Bar hiển thị tài khoản đang active + % quota Gemini (hoặc cảnh báo `Locked` / `Verify` nếu tài khoản gặp sự cố); click vào Status Bar để mở Quick Switcher.

---

## Cài đặt & Phát triển

### Yêu cầu
- **Node.js** >= 20
- **Antigravity IDE** (hoặc VS Code `^1.95.0`)

### Chạy thử ở chế độ phát triển (Extension Development Host)

```powershell
npm install
npm run typecheck
npm run build
```

Mở thư mục project trong Antigravity IDE và nhấn **`F5`** (đã cấu hình sẵn trong `.vscode/launch.json`) để mở cửa sổ Extension Development Host.

Để tự động rebuild khi sửa code:

```powershell
npm run watch
```

### Đóng gói & Cài đặt `.vsix`

```powershell
npm run package
```

Lệnh trên sẽ build `dist/` và tạo file `antigravity-account-manager-0.1.0.vsix`. Cài đặt vào Antigravity IDE bằng một trong hai cách:
- Giao diện: **Extensions (`Ctrl+Shift+X`) $\rightarrow$ `...` $\rightarrow$ Install from VSIX...**
- CLI:
  ```powershell
  antigravity-ide --install-extension antigravity-account-manager-0.1.0.vsix
  ```

---

## Hướng dẫn sử dụng nhanh

1. Mở icon **Antigravity Accounts** trên thanh Activity Bar bên trái.
2. Bấm **Capture** để lưu tài khoản đang đăng nhập trong IDE, hoặc **Add Account** để đăng nhập thêm các tài khoản Google khác.
3. Bấm biểu tượng **Refresh** để cập nhật quota của tất cả tài khoản.
4. Bấm biểu tượng **Shield** (trên thanh công cụ hoặc trên từng thẻ tài khoản) để kiểm tra xem tài khoản có bị khóa dịch vụ (`https://antigravity.google.com/appeal`) hay yêu cầu xác minh hay không.
5. Bấm **Switch** trên thẻ tài khoản muốn dùng để chuyển sang và làm việc tiếp (hoặc nút nguồn **Power** để dùng chế độ restart toàn bộ IDE).

---

## Cấu hình (Settings)

| Key | Kiểu | Mặc định | Mô tả |
|---|---|---|---|
| `antigravityAccountManager.autoRefreshMinutes` | `number` | `5` | Chu kỳ tự động làm mới quota (phút). Đặt `0` để tắt. |
| `antigravityAccountManager.quotaCacheTtlMinutes` | `number` | `5` | Thời gian giữ cache quota giữa các lần reload cửa sổ (phút). |
| `antigravityAccountManager.switchMode` | `"reloadWindow" \| "restartIde"` | `"reloadWindow"` | Cách áp dụng tài khoản mới cho Antigravity IDE. |
| `antigravityAccountManager.confirmBeforeRestart` | `boolean` | `false` | Hiển thị hộp thoại xác nhận trước khi restart toàn bộ IDE. |
| `antigravityAccountManager.autoCaptureActiveAccount` | `boolean` | `true` | Tự động lưu tài khoản đang active mỗi khi đăng nhập trên IDE. |
| `antigravityAccountManager.checkHealthOnAdd` | `boolean` | `true` | Tự động probe kiểm tra lock/xác minh 1 lần khi thêm hoặc capture tài khoản mới. |

---

## Lệnh (Commands)

| Command ID | Tiêu đề |
|---|---|
| `antigravityAccountManager.addAccount` | Add Google Account |
| `antigravityAccountManager.captureCurrent` | Capture Active Account |
| `antigravityAccountManager.refreshAllQuotas` | Refresh All Quotas |
| `antigravityAccountManager.checkAllHealth` | Check Account Locks & Health |
| `antigravityAccountManager.quickSwitch` | Quick Switch Account... |
| `antigravityAccountManager.openDashboard` | Open Account Manager Tab |
| `antigravityAccountManager.reloadWindow` | Reload IDE Window |

---

## Kiến trúc & Bảo mật

```text
├── src/
│   ├── extension.ts                  # Entry point, đăng ký commands & views
│   ├── shared/types.ts               # Shared types giữa Extension Host & React UI
│   ├── services/
│   │   ├── accountManager.ts         # Điều phối state, auto-capture, switch, refresh & health
│   │   ├── accountStore.ts           # Lưu token (SecretStorage) & metadata/cache (globalState)
│   │   ├── antigravityApi.ts         # Wrapper cho vscode.antigravityUnifiedStateSync
│   │   ├── oauthService.ts           # Google OAuth loopback & refresh token
│   │   ├── cloudCodeQuotaService.ts  # Query CloudCode API (4 buckets) & local LS fallback
│   │   ├── accountHealthService.ts   # Inference probe phát hiện TOS lock / verification
│   │   ├── osCredentialService.ts    # Đọc/ghi OS Keyring (gemini:antigravity)
│   │   ├── ideSwitchService.ts       # Full IDE restart & state.vscdb writer (sql.js)
│   │   └── protobufUtils.ts          # Encode/decode protobuf cho UnifiedStateSync
│   └── views/
│       ├── webviewProvider.ts        # Sidebar WebviewView & Dashboard WebviewPanel
│       └── statusBarManager.ts       # Status Bar item & tooltip
├── webview/src/                      # React UI (App, AccountCard, CSS theme-aware)
└── test/                             # Unit tests (node:test)
```

- **Lưu trữ bảo mật**: `accessToken` và `refreshToken` được mã hóa qua `vscode.SecretStorage` (OS Keychain/Credential Manager), không ghi plaintext vào `globalState`.
- **Webview CSP**: Sử dụng `nonce` ngẫu nhiên và `webview.cspSource`; mọi liên kết ngoài mở từ Webview đều được kiểm tra giao thức `https://` qua `sanitizeHttpsUrl()`.

---

## Kiểm thử

```powershell
node --test "test/accountHealthService.test.ts"
npm run typecheck
npm run build
```
