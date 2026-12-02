# Task 2.1 closeout and repository reorganization

Date: 2026-12-02. Branch: `main`. Both requested phases are implemented. Phase A is committed; Phase B is deliberately uncommitted and unstaged for Owner review and runtime acceptance. Nothing was pushed. No review ZIP or new release archive was created. Task 2.2 was not started.

## Checkpoints and acceptance

- Original HEAD: `bd66e3c86927ab3b8a9459ebab75654f670a2b3b`.
- Phase A checkpoint: `57ad19fb1f450a8b49b68ad2440c263a3c9ec4b4` — `Complete Task 2.1 admin dashboard foundation`.
- The Owner reported real Admin login and Catalog testing and accepted the functional foundation. That report is distinct from the agent's automated fixture verification.
- Phase A staged only root README and 30 reviewed dashboard files. Backend tracked files were unchanged. The existing secret checker passed on 463 candidate files, intended staged files were reviewed, and `git diff --cached --check` passed before committing.
- `.agents/skills/` stays local and untracked. Its seven skill directories/172 candidate files and provenance were inspected; complete redistribution licensing was not established. The installed UI/UX Pro Max skill was preserved and used for the sidebar correction. Only one bundle supplied a top-level license; the checkpoint did not include any skill files.

## Sidebar correction

The original floated Planned badge could wrap beside long labels inside a fixed-height menu row. The fix uses a flex label/text/badge layout, explicit line heights, content-sized expanded rows with a 32px minimum, centered icons and nonshrinking badges. Long labels wrap instead of being vertically clipped. Full labels and Planned state are also available through native menu titles. Collapsed rows retain 32px geometry, existing menu behavior and disabled semantics. The scrollable sidebar child no longer compresses its menu to fit short windows; the scrollbar is thin and remains usable. No other screen was redesigned, and no planned module was enabled.

Phase A TypeScript, production build and all 25 fixture tests passed. The browser access host reported unavailable in this turn. No new screenshot or exact 1440 × 900 / 1280 × 720 expanded/collapsed verification is claimed; these remain Owner visual checks.

## Final application layout

```text
cockpit-api-server/
├── .git/                         same repository and remote; no push
├── .agents/skills/               preserved local skill installation
├── backend/
│   ├── src/                      NestJS application + environment-path helper
│   ├── migrations/               unchanged 001–027
│   ├── scripts/
│   ├── test/
│   ├── deploy/
│   ├── package.json
│   ├── package-lock.json         unchanged dependency resolutions
│   ├── tsconfig.json
│   ├── Dockerfile
│   └── .dockerignore
├── frontend/
│   ├── src/
│   ├── licenses/
│   ├── DESIGN.md
│   ├── README.md
│   ├── TASK-2.1-REPORT.md
│   ├── index.html
│   ├── package.json, package-lock.json
│   ├── tsconfig.json, vite.config.ts, vitest.config.ts
│   └── .gitignore
├── docs/
├── docker-compose.yml            byte-identical root orchestration
├── .env, .env.admin              original ignored secrets, not moved/copied
├── .env.example, .env.admin.example
├── AGENTS.md
├── IMPLEMENTATION.md, README.md
├── .gitattributes, .gitignore, .dockerignore
└── retained local generated/evidence directories (see below)
```

There is no root npm package/workspace and no new build system, Tauri, Telegram, procurement or storefront scaffold. Future locations are documented only.

## Move and path adaptations

Mapped **244 checkpoint files** by old/new application path: **214 backend files** and **30 frontend files**. Git-object comparison, respecting attributes, found **231 identical files** and **13 intentionally adapted files**. New `backend/src/environment.ts` is not counted as a moved file. The mapping compares the unstaged working files directly with checkpoint objects; no temporary staging of Phase B was used.

| Moved file with adaptations | Reason |
| --- | --- |
| `backend/package.json` | migrate/bootstrap/revoke explicitly read `../.env.admin` |
| `backend/src/app.module.ts` | ConfigModule points at the original root `.env` |
| `backend/src/cli.ts` | dotenv points at the same root `.env`, preserving process/admin precedence |
| `backend/scripts/configure-runtime.cjs` | read/write the existing root env files; backend SQL stays local |
| `backend/scripts/verify-runtime.cjs` | read the original root env files; evidence now under backend |
| `backend/scripts/secret-check.cjs` | scan repository-wide candidates and root secrets; skip removed old paths during unstaged moves |
| `backend/scripts/package-release.cjs` | distinguish backend inputs from repository source hashes; extracted kits keep local `.env.admin` CLI paths |
| `backend/test/database.test.cjs` | add focused checkout-versus-release environment-path coverage |
| `backend/deploy/STAGING.md`, `READINESS.md` | repair current relative doc links and local working-directory guidance, retaining historical evidence |
| `frontend/README.md`, `DESIGN.md`, `TASK-2.1-REPORT.md` | new locations, closeout design/acceptance and historical-path notes |

The environment helper chooses repository-root files only for `backend/` beside `.git`; extracted releases/Docker keep application-local lookup. Explicit process variables retain precedence. No private environment file or external loader was opened for manual inspection, duplicated, moved or edited. The secret checker alone read root secrets internally for comparison and printed no values.

All backend business modules, controllers, protocol/transport, Source allocation, subscription, Commerce, Usage and privilege-policy files are unchanged. Only `app.module.ts` and `cli.ts` have environment-path adaptations; imports within moved directories still resolve unchanged. Migration discovery and privilege checksum reads remain module-relative, resolving `backend/migrations/`. PowerShell launcher paths, child-process CWDs, embedded PostgreSQL fixtures, SQL grants and execution manifests resolve correctly with the unchanged subtree structure.

Shared docs stay at the root. Root README contains current commands; active API/release-gate links and Task 1.6/1.7 local runbook working directories were updated. Historical acceptance statements/checkpoint SHAs were retained. Root AGENTS.md describes application boundaries and business invariants.

## Migration and dependency preservation

All **27 migrations match their pre-move SHA-256 hashes byte-for-byte**. Per-file evidence: [migration checksums](task-2.1-migration-checksums.json). Root `.gitattributes` adds `backend/migrations/*.sql -text`; the original historical rule remains. No migration was run against Owner staging.

Both dependency lockfiles match checkpoint content and were installed using `npm.cmd ci --ignore-scripts` in their respective new directories. No version or lockfile resolution was changed. Backend TypeScript and native fixture execution worked after installing from that lockfile. The existing embedded PostgreSQL fixture rehydrates its own bundled native files when needed.

Backend npm audit now reports **one critical transitive `cross-spawn` advisory** for the already-locked `7.0.0–7.0.6` range. This is inherited dependency state, not a dependency change from the move. It was not automatically fixed. Frontend audit reports zero findings. Dependency remediation should be reviewed separately.

## Docker and PostgreSQL

The repository path, root Compose file, default project `cockpit-api-server`, service `postgres`, network `cockpit-api-server_default`, image `postgres:18-bookworm`, and volume identity remain unchanged. Final read-only inspection showed:

- Container: `cockpit-api-server-postgres-1`, ID `1351995ef386f7f7ebc2cde646dfefbe2a1c28f3f68965a3e5539a9e2fa10a91`, healthy.
- Volume: `cockpit-api-server_postgres_data` → `/var/lib/postgresql`, read/write.
- Published port: only `127.0.0.1:5432` → `5432/tcp`.

No database queries were sent to staging, and no mutating container/volume/network operation was executed. In particular, no recreate, down, prune, password/role change, reset or staging migration occurred. `docker compose config --quiet` passed without printing interpolated credentials. The container's configured database was not queried or its secret-bearing environment printed; `shop_tns_staging` remains the Owner-specified database.

Compose currently contains PostgreSQL only, so no new service/build entry was invented. Backend Dockerfile COPY paths remain valid with `./backend` as context; backend `.dockerignore` moved with it. A root defensive `.dockerignore` also excludes nested secrets/dependencies/evidence/releases. Docker build inputs and paths were verified statically; a new Docker image was not built. Existing deployment release paths remain self-contained; no new release package was produced.

## Actual post-move verification

| Check | Result |
| --- | --- |
| Backend `npm.cmd ci --ignore-scripts` | PASS; unchanged lockfile |
| Backend `npm.cmd run build` | PASS |
| `node --test --test-concurrency=1 test/database.test.cjs test/release.test.cjs` | PASS: 8 tests, disposable PostgreSQL only |
| `node --test --test-name-pattern=B4-F01 test/upstream-local-real.test.cjs` | PASS: 10 tests including nested manifest cases; no real upstream execution |
| Migration discovery and bytes | PASS: all 27 files discovered and identical |
| Package scripts / CLI / PowerShell / privilege SQL / Docker COPY paths | PASS: static existence and contract checks |
| Repository-wide secret check | PASS after relocation; root secret values withheld |
| Frontend `npm.cmd ci --ignore-scripts` | PASS; unchanged lockfile; audit 0 |
| Frontend typecheck and production build | PASS |
| Frontend fixture tests | PASS: 25 tests in 3 files |
| Vite local readiness | PASS: `/login` and `/src/App.tsx` returned HTTP 200 on 127.0.0.1:5173 |
| Root Compose quiet validation | PASS |
| Git whitespace and empty index checks | PASS |

The first sandboxed backend fixture run could not start PostgreSQL; the manifest safety case could not create a temporary Windows symlink. Both were rerun with the required execution permission and passed. No security setting was altered and no test assertion was weakened. Full backend regression and Task 1.7 live acceptance were not repeated. The frontend retains its existing large-bundle warning; no unrelated performance refactor was made.

## Exact PowerShell startup

Backend, clean terminal:

```powershell
Set-Location D:\cockpit-api-server
. "$env:LOCALAPPDATA\ShopTNS-Staging\load-env.ps1"
Set-Location D:\cockpit-api-server\backend
$env:HOST = '127.0.0.1'
$env:PORT = '3000'
$env:GATEWAY_EXECUTION_MODE = 'off'
npm.cmd ci --ignore-scripts
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Backend build failed' }
npm.cmd start
```

Frontend, separate terminal:

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd ci --ignore-scripts
npm.cmd run dev
```

URLs stay **http://127.0.0.1:3000** and **http://127.0.0.1:5173/**. Do not start a duplicate backend if the existing Owner-started instance is still listening. Restart it with the commands above when the Owner performs runtime acceptance. The agent-owned Vite preview was stopped after readiness checks.

External loader: no edit required for normal environment-only loading. Invoke it at the original root, then explicitly select `backend/` afterward. If an Owner shortcut appends `npm` or `node dist/main.js`, make that shortcut run `Set-Location D:\cockpit-api-server\backend` after dot-sourcing; do not duplicate secrets or change loader values. The external file was not silently inspected or modified.

## Retained local files and final Git state

Root `node_modules/`, `dist/`, `.test-data/` and `release/` were not moved/deleted. Old `admin-dashboard/` retains generated `node_modules/`, `dist/`, a `.vite/` cache and empty source directories; no application source remains there. Root `.gitignore` now excludes `.vite/` at any level as well as the existing nested secrets/build/evidence patterns. New build outputs/dependencies are under each application and ignored. Existing acceptance evidence and Owner release artifacts remain intact.

After Owner runtime acceptance, root `node_modules/` and `dist/`, plus the generated-only old `admin-dashboard/`, are obsolete for the new commands and may be removed by the Owner. Do not remove root `.test-data/` or `release/` without reviewing their contents separately. No cleanup was performed on unknown local files.

Git stays on `main` at the Phase A checkpoint. Phase B appears as unstaged old-path deletions, new untracked `backend/` and `frontend/`, root documentation/configuration changes, new AGENTS/report/checksum files, and the deliberately untracked `.agents/`. Nothing from Phase B is staged or committed; generated/private files are excluded. Review moves using the mapped checksum evidence rather than treating the unstaged old-path deletions as data loss.

Final porcelain summary: 9 modified entries, 243 deleted old-path entries and 6 untracked entries (`.agents/`, `AGENTS.md`, `backend/`, `frontend/`, this report and the migration-checksum JSON). `git diff --cached --quiet` returned 0. Final relocated secret scan passed on 468 candidate files.

**Readiness: Phase A closed out with a recoverable commit; Phase B implemented and verified for Owner review. Real runtime restart and exact browser layout acceptance remain Owner-operated.**

## Finalization after Owner runtime acceptance

The Owner confirmed post-reorganization runtime acceptance before requesting finalization. The previous uncommitted status above is a historical snapshot. Finalization rechecked the 244-file move mapping, the 13 documented adaptations and all 27 migration hashes. No unexpected business-code or dependency-lock changes were found. The existing PostgreSQL container remains healthy with the same ID and `cockpit-api-server_postgres_data:/var/lib/postgresql` mount. No database or container mutation was performed.

Cleanup inspection compared 11,066 root dependency files with `backend/node_modules`: all matched except generated `.package-lock.json`; no private-configuration filenames or links were found. Root `dist/` contains 122 emitted JavaScript/map files. A running Node process uses relative `dist/main.js`, and its working directory cannot be established from the available process metadata. Root `node_modules/` and `dist/` are therefore retained rather than risking an active process.

The old `admin-dashboard/` contains 29,826 generated files under dependencies/build/cache directories and empty source/license directories. All non-cache dependency bytes match `frontend/`, with no remaining existing tracked application file or filesystem link. Automatic approval review nevertheless rejected its recursive deletion as “blocked by policy”; the directory is retained, and no alternative deletion method was attempted. Root `.test-data/`, `release/`, `.agents/`, environment files and Docker data were not removed.

The reorganization commit contains only the reviewed moves, path adaptations, documentation and ignore/attribute protections. Local third-party skills remain untracked. The separate cross-spawn investigation and remediation are intentionally outside this commit.
