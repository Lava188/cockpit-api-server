# Task 2.7 · Shop TNS Admin Desktop

The starting checkpoint was `08ed2de50c4d9b7e9eac33e252eec9c2e875c98b` on `main`, the accepted Task 2.6 commit. `README.md`, `docs/operator-guide.md` and `start-backend.ps1` already contained Owner work. The repository schema checkpoint is `040_lifecycle_access.sql`. Desktop requires the same Backend and schema as the web dashboard.

## Application and trust boundaries

- The Tauri 2 window uses `com.shoptns.admin`, version `0.1.0`, native decorations and original TN icons. Its initial size is 1440 × 900 CSS pixels with a 1100 × 680 minimum. Windows bundles NSIS. macOS configuration bundles an `.app` and DMG.
- `frontend/src-tauri/` bundles `frontend/dist/`. Both entry points share React, Refine, Ant Design, TanStack Query, the centralized Admin client and business routes. Desktop uses hash routing so reloading a route still resolves to the packaged entry point. The web entry point keeps browser routing and the existing Vite proxy.
- The main local WebView uses private browsing and can read, test and save the connection profile, make scoped Admin requests, and write text to the clipboard. Native navigation accepts the packaged application origin and, in development builds, Vite on loopback. New WebView windows are denied. CSP restricts scripts, styles, local fonts and IPC. Ant Design requires inline styles. Production developer tools are disabled.
- Native Rust HTTP builds requests from the current saved origin and the allowed Admin path families and methods. It validates path segments and bounds request and response sizes. It rejects redirects, uses system certificate roots, ignores ambient proxy settings, and disables automatic HTTP retries. Anonymous checks are limited to `/health` and `/ready` and carry no credentials. Native clipboard permission allows text writes only.
- Sign-in uses the Backend’s existing contract. The WebView keeps the bearer in memory with the server expiry, and Rust checks its in-memory digest and the connection revision before dispatch. Profile changes discard the digest, reload the WebView and clear the session, query state and one-time issued keys. They discard the old local session. **Log out** before switching if the server-side session must be revoked immediately. A request already sent to the former Backend may finish there. Use the existing operation reference and verify the result before attempting a new grant or issuance.
- The native application persists only the origin in `backend-origin.txt` in the application config directory. Clipboard text placed there by an operator remains subject to OS clipboard and clipboard history behavior. Build artifacts source frontend assets from `frontend/dist/`. Backend `.env` files, loaders, credentials, PostgreSQL, Docker and the NestJS server remain on the server side.

The npm lockfile pins Tauri API and CLI `2.13.0` and the clipboard manager `2.5.0`. Cargo.lock resolves Tauri `2.13.0`, `tauri-build` `2.8.0`, the clipboard manager `2.5.0`, the native client’s Reqwest `0.12.28`, Rustls `0.23.48` and Ring `0.17.14`. The existing dashboard version remains `0.1.0`.

## Windows x64 setup and commands

For builds, install Node.js 24, [Rust via rustup](https://rustup.rs/), and [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with **Desktop development with C++**, the MSVC x64 tools and a Windows SDK. Windows requires the [WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The NSIS installer uses Tauri’s default WebView2 bootstrapper if the runtime is missing. Check toolchain and target in a fresh PowerShell terminal. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) · [Windows installer](https://v2.tauri.app/distribute/windows-installer/)

```powershell
node -v
npm.cmd -v
rustc -vV
cargo -V
rustup toolchain install stable-x86_64-pc-windows-msvc
rustup default stable-x86_64-pc-windows-msvc
rustup target list --installed
Set-Location D:\cockpit-api-server\frontend
npm.cmd ci --ignore-scripts
npm.cmd run tauri dev
```

Stop native development before producing and testing the installer. From `frontend/` run:

```powershell
npm.cmd run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis -- --locked
Get-ChildItem .\src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\*-setup.exe |
  Select-Object FullName, Length
```

Open the setup executable and launch **Shop TNS Admin** from Start. An unsigned acceptance installer can display Windows trust warnings. Keep normal OS security controls enabled. Installed users need WebView2 and a running Backend. Vite, Node.js and Rust are build tools and are unnecessary on the installed client. Uninstall from **Settings → Apps → Installed apps**.

## macOS setup and commands

Use a Mac running the architecture you intend to accept. Install Node.js 24, Rust, and Xcode Command Line Tools. `uname -m` reports `arm64` for the native Apple Silicon shell and `x86_64` for Intel or a shell under Rosetta. Prefer a native Apple Silicon shell on Apple Silicon. Provision both Rust targets only when explicitly building a universal bundle. [macOS app bundle](https://v2.tauri.app/distribute/macos-application-bundle/) · [DMG packaging](https://v2.tauri.app/distribute/dmg/) · [Signing and notarization](https://v2.tauri.app/distribute/sign/macos/)

```sh
xcode-select --install
xcode-select -p
node -v
npm -v
uname -m
rustc -vV
cd /path/to/cockpit-api-server/frontend
npm ci --ignore-scripts
# Apple Silicon
rustup target add aarch64-apple-darwin
npm run tauri build -- --target aarch64-apple-darwin --bundles app,dmg -- --locked
# Intel, on the Intel build machine
rustup target add x86_64-apple-darwin
npm run tauri build -- --target x86_64-apple-darwin --bundles app,dmg -- --locked
```

Use `src-tauri/target/<target>/release/bundle/macos/` for the `.app` and `src-tauri/target/<target>/release/bundle/dmg/` for the DMG. Direct distribution outside the Mac App Store calls for Developer ID signing and notarization before sharing. macOS native build and acceptance are pending on the Owner’s Mac.

## Connection and Owner acceptance

**Windows x64 core functionality is Owner accepted.** The Owner’s screenshots show the native window, local connection testing at `http://127.0.0.1:3000`, **Save and sign in**, successful Admin authentication, and data in Overview and Settings. Gateway mode was **Off**, Backend and Database were **Ok**, and Readiness was **Unavailable**. The connection and Admin sign-in worked in this state.

Overview showed two customers, both enabled, zero active subscriptions, zero orders needing attention, zero eligible Source inventory and two disabled Sources. It showed 16 attempts, 16 completed, zero failed, two JSON and 14 SSE executions, a 100% success rate and 110,521 finalized tokens. There were no verified payments. These figures match the accepted staging history.

The remaining checks below are separate from the Owner’s confirmed evidence.

1. Start the existing PostgreSQL container and Backend with the root startup instructions. On the same machine select **Local development** and use `http://127.0.0.1:3000`. Use an approved **Remote server** HTTPS origin for a separately deployed Backend. A Mac’s loopback address refers to the Mac itself.
2. Use **Test connection → Save and sign in**. Local HTTP accepts literal loopback endpoints only. Use an origin without a path, user info, query or fragment. The app checks reachability independently of Gateway readiness. A `503` readiness response has the same wire shape for Gateway maintenance and a database readiness failure. Sign in and check the separate Backend, database and Gateway fields in **Settings**.
3. With Vite stopped, sign in, open Overview, Catalog, Source Inventory, Customers, Subscriptions, API Keys, Orders & Payments, Usage & Executions, Audit Logs and Settings. Open an available drawer and check selection, Copy, and keyboard focus at 1440 × 900, 1280 × 720 and the minimum size. Use the installed app’s native minimize, maximize, restore and close buttons. Confirm restart or reload requires sign-in.
4. Stop a disposable Backend to check the unavailable state and manual retry. Check invalid credentials, expiry, permission denial, logout and server switching on a disposable Backend or controlled fixtures. For the complimentary grant, use existing controlled evidence or disposable inventory. Check the manual picker, one-time Copy and the same-operation recovery path before testing any retry after an ambiguous response.

## Verification record

- Windows verification used Node `24.22.0`, npm `11.19.1`, portable Rust and Cargo `1.100.1` targeting `x86_64-pc-windows-msvc`, MSVC `14.44.35207`, Windows SDK `10.0.26100.0` and WebView2 `158.0.4370.45`.
- The shared production frontend build and Backend build passed. The browser smoke run used a disposable NestJS instance and PostgreSQL. It checked invalid and successful sign-in, Overview, Categories, Source Inventory, Customers, Subscriptions, API Keys, Orders & Payments, Usage & Executions, Audit Logs, Settings and reauthentication after reload.
- The focused Backend runs passed 12 tests across Operations, Source Allocation and the ordinary Gateway fixture, including the controlled complimentary grant, exact Source selection, conflict and same-operation replay. Staging business data and live suppliers were outside verification.
- The frontend suite passed 81 of 85 cases during native compilation. The four Catalog and Source cases that failed or timed out passed on a single-worker rerun. The two manual Source picker cases also passed on an isolated rerun. The existing jsdom stylesheet diagnostics remain.
- Six Windows transport tests passed for URL validation, request scope, credential-free health probes, Gateway readiness during maintenance, redirect rejection, nested TLS errors and the token and revision boundary on server changes. A separate loopback TLS fixture confirmed that an untrusted certificate is rejected and reported as a TLS failure.
- A browser harness exercised the desktop-specific React UI with simulated IPC and real disposable Admin reads. The connection modal fit 1440 × 900, 1280 × 720 and 1100 × 680. The grant drawer and Category selector fit the minimum size, and the keyboard skip link retained the hash route.
- The previous Windows release completed a current-user NSIS installation on `D:`, registered the Start menu shortcut and uninstaller, and launched a responsive window through the shortcut. That installer was 4,291,083 bytes with SHA-256 `C42AB8E308A6CF3415C23C79E4B77506911C4C0AD43AF344B98EDBFFC6E69CBC`. The Owner subsequently verified installed sign-in and core Backend connectivity. The corrected installer replaces the output file in the build directory.
- The Vite watcher excludes `src-tauri/` so the Windows executable and generated files are outside its watch scope. An isolated Vite invocation with the project configuration started and served the dashboard after the native build.
- The existing Vite chunk-size warning remains. A live remote HTTPS Backend is pending an approved deployment endpoint.

## Closeout and remaining work

The shared Settings cards allocate width to both labels and values. They wrap at word boundaries and stack within narrow cards. The fix applies to **Application**, **Gateway limits**, **HTTP protection** and **Discovery and Source validation**. Admin responses and configuration values retain their existing contract.

The rebuilt, unsigned Windows x64 NSIS installer is `frontend/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Shop TNS Admin_0.1.0_x64-setup.exe`. It is **4,292,668 bytes** with SHA-256 `93F07BECD39F9B4BD6A9EF1D86E607FCE7A0A12DDF318589BB5D20456FD6C982`. The existing Owner installation was left in place. Close the running app and launch the updated installer when ready:

```powershell
Start-Process -FilePath 'D:\cockpit-api-server\frontend\src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\Shop TNS Admin_0.1.0_x64-setup.exe'
```

Frontend typecheck, the shared production build and 33 focused frontend tests passed. A Chromium harness loaded the built Settings page with a simulated desktop bridge. At 1440 × 900, 1280 × 720 and 1100 × 680, all four cards fit. The affected HTTP value had 173 px, 272 px and 184 px respectively. The 1280 × 720 card stacked the label above its value, and the two other sizes used separate columns. The checks covered word wrapping and overflow in the adjacent cards.

Repository and bundled-asset secret scans passed. The npm manifest matches its lockfile, and Cargo resolved the locked graph for the Windows build. Git confirmed no migration or Git attribute changes since Task 2.6. Private environment files, frontend output, Rust targets and generated Tauri permission files remain ignored.

Pending Windows checks include full uninstall execution, installed session reset after application restart, installed operation with Vite stopped and independent checks of native window controls. macOS native packaging and acceptance and an approved remote HTTPS connection remain pending. The existing Vite bundle-size warning remains.

Next is **Task 3 — Telegram Shop, Payment and Automated Fulfillment**. Follow-on work includes the macOS build, Task 4 VPS deployment and remote HTTPS verification, the Model Discovery freshness policy before commercial launch, production Gateway resource sizing, historical test-suite cleanup and Automated Source Procurement (moved into Task 3.7, [procurement](task-3.7-procurement.md)).

The Owner accepted the Windows Desktop closeout. Source changes cover `frontend/src-tauri/`, `frontend/src/platform/`, shared frontend integration, Vite configuration, Settings styles and focused tests. The Owner’s separate `start:staging` addition in `backend/package.json` and the corresponding startup documentation changes are outside the Task 2.7 commit. The previously observed untracked root `start-backend.ps1` was absent at closeout. The Owner’s local startup workflow uses `npm.cmd run start:staging` and the external Owner-managed loader.

Backend migrations, staging business writes, live supplier traffic, automatic updates, signing and VPS deployment are outside this release. The inherited-model freshness policy and production resource sizing retain their existing decision gates.
