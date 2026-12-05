# Task 2.8 · Multi-platform desktop and release preparation

## Checkpoint and target platforms

Started from the accepted Task 2.7 commit `f3bb487785864143b89be58dbb482bbaa35f898c` on local main, one commit ahead of the local `origin/main` tracking ref. The Owner's existing edits were in `README.md`, `backend/package.json` and `docs/operator-guide.md`. The README carries forward the Windows staging startup command, and the edits to the other two files are preserved. The schema checkpoint is `040_lifecycle_access.sql`.

| Platform | Standard GitHub runner | Rust target | Bundles |
| --- | --- | --- | --- |
| Windows x64 | `windows-2025` | `x86_64-pc-windows-msvc` | NSIS |
| macOS Apple Silicon | `macos-15` | `aarch64-apple-darwin` | `.app`, `.dmg` |
| macOS Intel | `macos-15-intel` | `x86_64-apple-darwin` | `.app`, `.dmg` |
| Ubuntu 24.04 LTS x64 | `ubuntu-24.04` | `x86_64-unknown-linux-gnu` | `.deb`, `.AppImage` |

All platforms use the existing Tauri/Rust client and bundled React dashboard, with the same Settings layout, native decorations, icons, name and `com.shoptns.admin` identifier. Windows uses WebView2, macOS uses WKWebView, and Ubuntu uses WebKitGTK 4.1. System scaling and text metrics can vary. The local fonts, assets and shared hash routes travel with each package. [GitHub runner labels](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) · [Tauri GitHub pipeline](https://v2.tauri.app/distribute/pipelines/github/)

Tauri stores the origin in `backend-origin.txt` under `com.shoptns.admin` in the OS configuration directory. On Windows this is normally `%APPDATA%`, on macOS it is `Library/Application Support` under the home directory, and on Ubuntu it is `XDG_CONFIG_HOME` or the home directory's `.config`. Sessions and one-time issued keys stay in memory. Native Rust requests retain their TLS, origin, redirect, method and path restrictions. Windows and macOS use native trust stores, and Ubuntu uses the system CA bundle. Clipboard capability remains write-only. Test the clipboard under each desktop session and account for OS-managed clipboard history. The Backend, PostgreSQL, Docker and the private environment stay on the server. [Tauri paths](https://v2.tauri.app/reference/javascript/api/namespacepath/) · [Task 2.7 trust boundaries](task-2.7-desktop-application.md#application-and-trust-boundaries)

## Native build and installation

Use Node.js 24, rustup and a fresh frontend terminal without Backend environment variables. CI uses Rust 1.100.1. The optional local package verification commands require Python 3.11 or newer.

### Windows x64

Install Microsoft C++ Build Tools with Desktop development with C++, MSVC x64 and a Windows SDK. Installed clients use WebView2 Evergreen, and NSIS can bootstrap it when missing. Use full 7-Zip on PATH for package inspection. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) · [Windows installer](https://v2.tauri.app/distribute/windows-installer/)

```powershell
Set-Location D:\cockpit-api-server\frontend
rustup toolchain install 1.100.1 --profile minimal --target x86_64-pc-windows-msvc
rustup override set 1.100.1
npm.cmd ci --ignore-scripts
npm.cmd run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis -- --locked
python scripts/desktop-release.py package windows-x64
```

The installer is under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. Check `Get-FileHash <installer> -Algorithm SHA256`. Run the installer, launch **Shop TNS Admin** from Start and remove it via **Settings → Apps → Installed apps**. The unsigned installer can display Windows trust warnings. Use the approved artifact and retain OS security controls.

### macOS Apple Silicon and Intel

Install native Node.js 24, rustup and Xcode or the Xcode Command Line Tools. Use `xcode-select --install` when the tools are missing, then verify `xcode-select -p` and `clang --version`. Rust's macOS ARM64 minimum is 11.0. The application config declares **macOS 13.3** on both architectures as a conservative WKWebView baseline for Vite 7's Safari 16 output. Native verification at that floor is pending. `uname -m` distinguishes an ARM64 shell from an x86_64 shell. Use a native shell and Intel hardware for Intel acceptance. [Rust Apple prerequisites](https://doc.rust-lang.org/rustc/platform-support/apple-darwin.html) · [Vite 7 targets](https://v7.vite.dev/config/build-options#build-target)

```sh
cd /path/to/cockpit-api-server/frontend
npm ci --ignore-scripts
uname -m

# Apple Silicon
rustup toolchain install 1.100.1 --profile minimal --target aarch64-apple-darwin
rustup override set 1.100.1
npm run tauri build -- --target aarch64-apple-darwin --bundles app,dmg -- --locked
python3 scripts/desktop-release.py package macos-arm64

# Intel, on an Intel Mac
rustup toolchain install 1.100.1 --profile minimal --target x86_64-apple-darwin
rustup override set 1.100.1
npm run tauri build -- --target x86_64-apple-darwin --bundles app,dmg -- --locked
python3 scripts/desktop-release.py package macos-x64
```

Find the raw outputs under `src-tauri/target/<target>/release/bundle/macos/` and `src-tauri/target/<target>/release/bundle/dmg/`. Compare `shasum -a 256 <file>` to the checksum file. Open the DMG, drag **Shop TNS Admin** to **Applications**, eject the disk image and launch the installed copy. Quit and move the app to Trash to uninstall.

Tauri's `-` signing identity applies an ad-hoc signature without an Apple signing identity. Gatekeeper may still prompt or block downloaded builds. Developer ID signing identifies a publisher and notarization adds Apple's checks for distribution. Public distribution with those assurances requires separate Owner approval and signing/notarization setup. [macOS application bundles](https://v2.tauri.app/distribute/macos-application-bundle/) · [DMG](https://v2.tauri.app/distribute/dmg/) · [Apple signing through Tauri](https://v2.tauri.app/distribute/sign/macos/)

### Ubuntu 24.04 LTS x64

Use an Ubuntu desktop, an isolated Linux build environment or the Ubuntu runner. WebKitGTK 4.1 and GTK 3 are runtime libraries for the Debian build. Keep the OS CA bundle current. The AppImage also needs a compatible host kernel, glibc and graphics stack. Ubuntu 24.04 x64 is the target baseline. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) · [Debian packaging](https://v2.tauri.app/distribute/debian/) · [AppImage compatibility](https://v2.tauri.app/distribute/appimage/)

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  build-essential ca-certificates curl file wget libwebkit2gtk-4.1-dev \
  libssl-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev
pkg-config --modversion webkit2gtk-4.1
cd /path/to/cockpit-api-server/frontend
rustup toolchain install 1.100.1 --profile minimal --target x86_64-unknown-linux-gnu
rustup override set 1.100.1
npm ci --ignore-scripts
npm run tauri build -- --target x86_64-unknown-linux-gnu --bundles deb,appimage -- --locked
python3 scripts/desktop-release.py package ubuntu-amd64
```

Raw outputs are under `src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/deb/` and `src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/appimage/`. Run `sha256sum -c SHA256SUMS.txt` from the extracted Ubuntu build artifact or alongside all five release installers.

```sh
sudo apt install ./Shop-TNS-Admin_0.2.0_ubuntu-amd64.deb
shop-tns-admin
sudo apt remove shop-tns-admin

chmod +x ./Shop-TNS-Admin_0.2.0_linux-x64.AppImage
./Shop-TNS-Admin_0.2.0_linux-x64.AppImage
```

The Debian installation adds **Shop TNS Admin** to the application launcher. If the AppImage needs FUSE 2 on Ubuntu 24.04, install `libfuse2t64` alongside FUSE 3. If FUSE is unavailable, run `./Shop-TNS-Admin_0.2.0_linux-x64.AppImage --appimage-extract-and-run` or use the Debian package. Delete the standalone file to remove the AppImage. The per-user origin profile may persist after removal. [AppImage FUSE guidance](https://docs.appimage.org/user-guide/troubleshooting/fuse.html)

## GitHub Actions and release procedure

The [Desktop packaging workflow](../.github/workflows/desktop-release.yml) uses manual dispatch, immutable action SHAs, scoped npm and Cargo registry caches, `npm ci --ignore-scripts` and Cargo `--locked`. Build and verification jobs have read-only repository access. The [verifier](../frontend/scripts/desktop-release.py) checks versions, format, architecture and private-file patterns. Aggregation requires all four successful builds and the five expected installers with matching SHA-256 hashes. The optional draft job alone receives `contents: write` and `actions: read`. It accepts a successful manually dispatched run of this workflow from the same repository and default branch, checks that its commit matches the proposed tag, and re-verifies the exact installer set and hashes. It uploads those same installers and the checksum manifest to the draft. Seven-day Actions retention limits storage. Standard runner use is free for this public repository. Storage, larger runners and future private use remain subject to account limits and billing. [GitHub Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage)

### Version and assets

The working tree prepares **0.2.0** for Owner approval. The six version fields are the frontend package version, both project version fields in `frontend/package-lock.json`, the Tauri app version, the Cargo package version and the `shop-tns-admin` entry in `Cargo.lock`. The npm and Cargo dependency graphs are unchanged. The proposed tag is `desktop-v0.2.0`. Check alignment with `python scripts/desktop-release.py version` from `frontend/`. Verified local installers below are the earlier 0.1.0 builds. Release installers come from the approved 0.2.0 commit.

| Artifact | Release asset |
| --- | --- |
| Windows NSIS | `Shop-TNS-Admin_<version>_windows-x64.exe` |
| Apple Silicon DMG | `Shop-TNS-Admin_<version>_macos-arm64.dmg` |
| Intel DMG | `Shop-TNS-Admin_<version>_macos-x64.dmg` |
| Ubuntu Debian | `Shop-TNS-Admin_<version>_ubuntu-amd64.deb` |
| Linux AppImage | `Shop-TNS-Admin_<version>_linux-x64.AppImage` |

The DMGs contain their apps, and the two `.app.zip` files are separate Actions review artifacts. Local verification outputs are under `src-tauri/target/desktop-release/<platform>/`. When changing versions, move the previous review outputs out of that directory or verify from a fresh build directory.

### Owner dispatch and publication

1. Review the pending startup changes in `backend/package.json` and `docs/operator-guide.md`. Commit those two files first in a separate Owner startup commit so the new README's startup command is available. Stage only the approved Task 2.8 files for the next commit. Inspect `git diff --cached --check` and `git diff --cached --stat` before committing, and exclude local skills, environments and generated packages.

   ```powershell
   git status --short
   git add -- backend/package.json docs/operator-guide.md
   git diff --cached --check
   git diff --cached --stat
   git commit -m "docs: preserve the Windows staging startup procedure"
   git add -- AGENTS.md IMPLEMENTATION.md README.md .github/workflows/desktop-release.yml docs/assets/dashboard-catalog.png docs/assets/dashboard-overview.png docs/development-history.md docs/task-2.8-multiplatform-release.md frontend/README.md frontend/package.json frontend/package-lock.json frontend/scripts/desktop-release.py frontend/src-tauri/Cargo.toml frontend/src-tauri/Cargo.lock frontend/src-tauri/tauri.conf.json frontend/src-tauri/tauri.linux.conf.json frontend/src-tauri/tauri.macos.conf.json
   git diff --cached --check
   git diff --cached --stat
   git commit -m "feat(desktop): prepare Shop TNS Admin 0.2.0 release"
   git push origin main
   ```

2. Dispatch from `main` with **Use a verified build to draft a release** unchecked. Confirm all four package jobs and aggregation succeed. Record the numeric run ID from the build page URL and its full commit SHA. The build may be reviewed before approving a tag. [Manual dispatch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

   ```powershell
   gh workflow run desktop-release.yml --repo Lava188/cockpit-api-server --ref main -f prepare_draft=false
   gh run list --repo Lava188/cockpit-api-server --workflow desktop-release.yml --branch main --event workflow_dispatch
   $buildRun = '<successful build-only run ID>'
   $reviewDir = 'frontend/src-tauri/target/release-review'
   gh run download $buildRun --repo Lava188/cockpit-api-server --name verified-desktop-release --dir $reviewDir
   python frontend/scripts/desktop-release.py verify $reviewDir
   ```

3. Test the downloaded packages, including the [MacBook procedure](#macbook-acceptance-from-the-build-only-run). After approving 0.2.0 and its build, tag the **exact full commit SHA** from that run. Draft from that tag and the same run ID while the Actions artifact is available. A tag push by itself starts no workflow. Changes between build and tag require a new qualifying build. An expired build artifact requires a fresh build and verification.

   ```powershell
   $verifiedCommit = '<full commit SHA from the build-only run>'
   git tag -a desktop-v0.2.0 $verifiedCommit -m "Shop TNS Admin 0.2.0"
   git push origin refs/tags/desktop-v0.2.0
   gh workflow run desktop-release.yml --repo Lava188/cockpit-api-server --ref desktop-v0.2.0 -f prepare_draft=true -f "verified_run_id=$buildRun"
   ```

4. In **Releases**, inspect the unpublished draft's tag, five installers, `SHA256SUMS.txt`, signing notes and platform acceptance. If a draft already exists or an upload fails, review it before retrying. Use **Publish release** only after explicit Owner approval of public distribution. [GitHub release management](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)

### MacBook acceptance from the build-only run

Open **Apple menu → About This Mac**. Use `Shop-TNS-Admin_0.2.0_macos-arm64.dmg` for an Apple chip or `Shop-TNS-Admin_0.2.0_macos-x64.dmg` for an Intel processor. From the artifact directory on the Mac, run `shasum -a 256 <chosen-dmg>` and compare its output with `SHA256SUMS.txt`. Open the DMG, drag **Shop TNS Admin** into **Applications**, eject the DMG and launch the installed copy. Record any Gatekeeper result under the approved Mac policy. Then follow the [native acceptance checklist](#native-acceptance) and record macOS version, processor, installer hash and results. A test on one Mac covers its own architecture.

## Repository presentation and privacy

The English root README describes the product, implemented workflows, download status, architecture and setup. The Overview and Catalog screenshots capture the production dashboard with synthetic Admin API responses in an isolated browser harness. Existing Vietnamese operator instructions, Admin API contracts, implementation reports, deployment runbooks and acceptance records remain in place. The [former root README](development-history.md) preserves detailed development history with adjusted relative links.

GitHub reports this repository is public and the Releases page is empty. Tracked files on public refs remain accessible by direct path and Git history, including `IMPLEMENTATION.md`, reports and guides in `docs/`, `frontend/TASK-2.1-REPORT.md` and backend runbooks in `backend/deploy/`. Removing README links does not restrict access. Treat public-repository workflow artifacts as distributable to signed-in readers. Keep future confidential records in an Owner-approved private location and put sanitized material here. [Repository](https://github.com/Lava188/cockpit-api-server) · [Releases](https://github.com/Lava188/cockpit-api-server/releases) · [Workflow artifact access](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)

### Public inventory for pre-push review

| Publicly tracked material | Review focus |
| --- | --- |
| `IMPLEMENTATION.md` and 50 files under `docs/` on remote main | Engineering status, acceptance evidence, diagrams, Admin API contracts, operator and supplier test guidance. The former README is already public through Git history, and its new archive path is in this pending change. |
| `frontend/TASK-2.1-REPORT.md` and `frontend/DESIGN.md` | Checkpoint detail and local design tooling. |
| 21 files under `backend/deploy/` | Runbooks, service templates, topology defaults, access and database policy, and backup and restore procedures. Review deployment details before broadening distribution. |
| Root example environment files and 172 files under `.agents/skills/` | Configuration placeholders and third-party redistribution terms. |

Git records the 172 skill files being added in `51a5668` during Admin dashboard setup. The later reorganization added the local-only instruction without removing the already tracked files. Seven skill bundles are present. Only `ui-styling` ships a top-level license in this checkout (Apache 2.0). UI/UX Pro Max includes font license metadata, which covers listed fonts rather than establishing the bundle's redistribution terms. The remaining bundles have no tracked top-level license. Prior reports show use as optional design tools. The frontend and backend build/start paths and desktop packaging do not depend on these files.

After separate Owner approval, add `/.agents/skills/` as a root-anchored ignore rule, then run `git rm -r --cached -- .agents/skills` in a separate cleanup change. This removes paths from the index and preserves working copies. Inspect the staged deletions, confirm the local files remain, and keep this cleanup out of Task 2.8. The files would still be accessible through existing public Git history. No internal documents are part of the installer or draft asset set.

## Native acceptance

Use the exact reviewed artifact. Record the OS version, CPU, artifact hash and installation/removal results. Test the Debian and AppImage separately in a graphical Ubuntu 24.04 session. Use an approved disposable Backend for write operations.

1. Stop Vite. Install and launch the app. Verify bundled fonts, clipboard text writes, drawer keyboard focus, Settings wrapping and native window controls at 1440 × 900, 1280 × 720 and the minimum size, including desktop scaling.
2. Select **Test connection → Save and sign in** against an authorized local Backend. Check failed and successful sign-in, Overview, Settings and the expected Gateway Off/readiness results. Confirm the installed client works with Vite stopped.
3. Quit and restart. Confirm the saved origin persists and the app requires sign-in. Exercise logout, expiry, profile switching, Backend unavailability and one-time key clearing on a disposable account.
4. Verify an approved remote HTTPS origin once available and check TLS failure reporting on an untrusted fixture. Uninstall and confirm the platform removes the installed app or package.

Windows installed session reset, operation with Vite stopped, independent native window controls and uninstall remain pending on the updated installer. Both Mac architectures and Ubuntu still need graphical acceptance. Remote HTTPS requires an approved deployment. The historical frontend rerun and Vite bundle-size warning remain in the [Task 2.7 record](task-2.7-desktop-application.md#verification-record).

## Verification record

| Platform | Task 2.8 packaging |
| --- | --- |
| Windows x64 | Passed on Windows with Node 24.22.0 and Rust 1.100.1. The unsigned NSIS package reports 0.1.0 and contains the verified x64 PE payload. |
| macOS Apple Silicon | Pending a Mac or authorized hosted build. |
| macOS Intel | Pending an Intel Mac or authorized hosted build. |
| Ubuntu 24.04 x64 | Debian and AppImage built and verified in a disposable Ubuntu 24.04 x64 container with WebKitGTK 4.1 API (2.52.6), Node 24.22.0 and Rust 1.100.1. No graphical session was exercised. |

Windows artifact `frontend/src-tauri/target/desktop-release/windows-x64/release/Shop-TNS-Admin_0.1.0_windows-x64.exe` is **4,288,719 bytes** with SHA-256 `6c9f289c4c68865027373f72723c2d2622f286832ca495a7e5b5467f7afe0d0b`. The raw NSIS output `frontend/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Shop TNS Admin_0.1.0_x64-setup.exe` has the same hash.

The verified Ubuntu artifacts are under `frontend/src-tauri/target/desktop-release/ubuntu-amd64/release/`. Debian metadata reported package `shop-tns-admin`, version 0.1.0, architecture `amd64`, and runtime dependencies `libwebkit2gtk-4.1-0` and `libgtk-3-0`. The Debian and AppImage x86-64 ELF payloads matched the build ID `79494226ad2d30780ec058acfb3f33e6f8a0130c` of the compiled executable.

| Ubuntu artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `Shop-TNS-Admin_0.1.0_ubuntu-amd64.deb` | 6,427,688 | `81be041b700d9b128f5d05fcca82f352d02a1090d4ca7ff2173e5cbe866c7f1f` |
| `Shop-TNS-Admin_0.1.0_linux-x64.AppImage` | 84,773,368 | `03c4a519548590cc81f847cb2279c5593db0000ba68f784af3921828966c19b1` |

Typecheck and frontend production build passed. Six Windows Rust transport tests passed, including origin and scope checks, credential-free probes, TLS errors, redirects and token invalidation on server changes. Four focused Vitest files passed 40 cases covering Admin HTTP, providers, application workflows and complimentary grant Source selection. The full frontend suite was outside this run.

Local workflow lint and structural checks passed. Fixture checks exercised branch and tag validation, all five assets, checksum verification, rejection of missing platforms, unexpected files and files with mismatched hashes, and private file detection. Markdown rendering, local links, both screenshots and the Mermaid diagram were verified locally. No remote Actions run occurred.

The release preparation review verified 0.2.0 manifest and lockfile alignment, locked offline Cargo metadata, frontend typecheck and byte identity for migrations 001–040. It exercised the updated draft workflow's run filter with matching and non-matching repository, branch, commit, workflow, event and status fixtures. The aggregate verifier rejected missing, extra, empty and modified assets. The 0.1.0 local installers remain packaging evidence. The review did not rebuild installers or run hosted Actions.
