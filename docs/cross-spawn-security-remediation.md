# Targeted cross-spawn security remediation

Date: 2026-12-02. Reorganization checkpoint: `3fb417bf79af73a1db876160453d89d65ca9bdfb`. Owner-reported post-reorganization runtime acceptance preceded finalization. This security change is separate from the move and does not alter application/business code, migration bytes, frontend dependencies or staging data.

## Verified advisory and dependency scope

The actual `backend/` output of `npm.cmd audit --json` identified **GHSA-ghv9-86vm-4v8m / CVE-2026-137199**, titled “cross-spawn: Command injection on Windows when spawning batch files.” The npm finding was critical, and the advisory range was `>=7.0.0 <7.1.0`. This was verified against the [GitHub reviewed advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), which identifies 7.1.0 as the minimum patched 7.x release.

`npm.cmd explain cross-spawn` and `npm.cmd ls cross-spawn --all` showed one installed backend chain:

```text
cockpit-api-server
└── argon2@0.45.2                     production dependency
    └── cross-env@10.1.0              range ^10.1.0
        └── cross-spawn@7.0.6         range ^7.0.6; before fix
```

The production-only audit (`npm.cmd audit --omit=dev --json`) also reported this finding. It was not development-only. Production dependency membership does not by itself prove a remotely reachable runtime path.

## Shop TNS call-path assessment

- No direct cross-env/cross-spawn import or invocation was found in backend `src/`, `scripts/` or `test/`. Existing process helpers there use Node's own child_process API.
- Argon2's package install script is the fixed command `cross-env ZERO_AR_DATE=1 node-gyp-build`; it uses this dependency chain during installation/build tooling.
- Argon2's runtime module loads its native binding via node-gyp-build. Current Admin authentication calls Argon2 `hash`/`verify` with the existing password options, without constructing a batch command from login/password values.
- A clean runtime import of the installed Argon2 package confirmed it does not load cross-env or cross-spawn into Node's CommonJS module cache.
- Cross-env itself forwards CLI command/argument input to cross-spawn; using the vulnerable version to launch Windows batch commands with untrusted arguments would be relevant to this advisory. No such request-to-batch path was found in Shop TNS. This is a bounded source review, not a claim that arbitrary downstream tooling can never be exposed.

No exploit payload was executed. No Gateway/authentication implementation change was necessary.

## Minimal remediation

Executed from `backend/`:

```powershell
npm.cmd update cross-spawn --ignore-scripts --no-fund
```

npm changed exactly one package, resolving **7.0.6 → 7.1.2**. This is the available patched release selected within the existing parent range `^7.0.6`. Argon2 remains 0.45.2 and cross-env remains 10.1.0. No override, direct dependency addition, parent upgrade, major upgrade or `audit fix --force` was used. Install scripts were not run.

Only `node_modules/cross-spawn` changed in the lockfile package map: its version, resolved tarball URL and integrity. All other package entries and top-level lock metadata match the reorganization commit. `backend/package.json` is unchanged. The security commit consists of that three-line replacement and this report.

## Verification results

| Check | Before | After |
| --- | --- | --- |
| Installed backend cross-spawn | 7.0.6 | 7.1.2 |
| Complete audit, including development dependencies | 1 critical | 0 findings |
| Production-only audit (`--omit=dev`) | 1 critical | 0 findings |
| Argon2 / cross-env versions | 0.45.2 / 10.1.0 | unchanged |

Additional actual checks:

- `npm.cmd run build`: passed.
- Five focused dependency checks: passed. They checked the resolved version/range, ordinary executable arguments with spaces, a disposable Windows `.cmd` forwarding benign arguments, cross-env's ordinary environment/process launch, and native Argon2 hash/verify with the current Admin password options, including rejecting an incorrect password.
- `node --test test/release.test.cjs`: four tests passed, covering release integrity, secret/traversal rejection and staging preflight behavior.
- Clean Argon2 import reachability check: passed; cross-env/cross-spawn was not loaded.
- Lockfile isolation check: passed; exactly one package entry changed, no manifest/frontend lock changes.
- Migration SHA-256 verification: all 27 still match the preserved baseline.
- Repository secret scan and staged whitespace checks: passed before the separate commit.

The five focused checks are retained as local ignored verification evidence at `backend/.test-data/cross-spawn-security-smoke.cjs`, runnable from `backend/` using `node --test .test-data/cross-spawn-security-smoke.cjs`. The initial metadata assertion used a package.json subpath not exported by cross-env; it was corrected to read the same installed metadata directly, then all five checks passed. No production API was called, no disposable database was required for these dependency tests, and the full backend suite was not rerun. Existing frontend verification (typecheck/build/25 tests) was accepted from the reorganization phase because no frontend code or dependencies changed.

## Cleanup and remaining limitations

All three inspected obsolete directories remain present. Root `node_modules/` and `dist/` were retained because an active Node process uses relative `dist/main.js` and its working directory was not established safely. Root dependencies match the pre-fix backend install except generated npm metadata and still contain obsolete cross-spawn 7.0.6; the active `backend/` dependency resolution is 7.1.2. Do not use the obsolete root install for new commands.

Old `admin-dashboard/` was positively classified as generated dependencies/caches/build output and empty source directories, with no existing tracked app files or private configuration. Automatic approval review rejected its deletion as “blocked by policy”; it was retained without attempting another deletion route. Root `.test-data/`, `release/`, `.agents/`, `.env`, `.env.admin` and Docker data were untouched.

The existing PostgreSQL container remains healthy with its original ID, volume and mount; no Docker recreation, staging migration, role/password mutation or supplier call occurred. Exact browser viewport evidence remains unavailable from the prior closeout; Owner runtime acceptance is recorded separately. No new feature or Task 2.2 work was started.

**Readiness: repository reorganization accepted and committed; active backend dependency advisory remediated with focused verification. Ready to begin Task 2.2 when separately instructed. Obsolete-directory cleanup and exact browser screenshots remain disclosed follow-up items.**
