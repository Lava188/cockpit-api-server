# Shop TNS Admin · Task 2.1

Local React / TypeScript / Vite dashboard with Refine v5, Ant Design and React Router. Backend now lives in `../backend/`; shared configuration remains at the repository root. No Tauri, Rust, new service or database.

## Windows startup

Use the existing PostgreSQL container and start NestJS from `backend/` after loading `%LOCALAPPDATA%\ShopTNS-Staging\load-env.ps1` from the repository root. See the root README for exact commands. Do not recreate the healthy container. Keep `GATEWAY_EXECUTION_MODE=off`. Do not copy that loader or its secrets into this directory. Backend should listen at `http://127.0.0.1:3000` (the backend's default port). If its local port differs, change only the fixed loopback proxy target in `vite.config.ts`.

In a separate PowerShell terminal:

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd ci
npm.cmd run dev
```

Open **http://127.0.0.1:5173/** (login: `/login`, categories: `/catalog/categories`). `npm.cmd` avoids PowerShell's script execution restriction on npm.ps1. Vite binds only to 127.0.0.1 with a strict port and proxies only `/admin` to the fixed loopback backend. No CORS changes are required for development. No arbitrary host proxy.

Checks:

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

For a production API origin, set the **public origin only** before building:

```powershell
$env:VITE_ADMIN_API_ORIGIN = 'https://admin-api.example.com'
npm.cmd run build
Remove-Item Env:\VITE_ADMIN_API_ORIGIN
```

The example is a configuration placeholder, not a deployed endpoint. Production HTTPS API CORS must explicitly authorize the deployed frontend origin through a separately reviewed deployment configuration. `vite preview` has no API proxy; use it only with a configured API origin. Future Tauri can configure this same transport boundary without feature rewrites. Never put secrets in `VITE_*`: values are public build-time configuration.

## Authentication and API

All traffic uses `src/api/client.ts`, native fetch and typed wire contracts. Session credentials exist only in memory. Reload or a new tab requires login again; no remember-me, reset-password or fixed session lifetime is invented. Expiry follows the returned `expiresAt`. Protected pages check identity on entry, window focus and every 60 seconds; API 401 clears memory and redirects, whereas 403 keeps the session and reports access denial. Network errors are recoverable. Logout calls the backend to revoke the current session; a failed request is displayed and can be retried, rather than claiming revocation succeeded.

| Method | Path                                  | Use                                                |
| ------ | ------------------------------------- | -------------------------------------------------- |
| POST   | `/admin/auth/login`                   | `{login,password}` → `{token,tokenType,expiresAt}` |
| GET    | `/admin/auth/me`                      | Administrator identity                             |
| POST   | `/admin/auth/logout`                  | Session revocation                                 |
| GET    | `/admin/categories?limit=20&offset=N` | Category pages                                     |
| GET    | `/admin/categories/:id`               | Category details                                   |
| POST   | `/admin/categories`                   | `{code,name,description,status}`                   |
| PATCH  | `/admin/categories/:id`               | `{name,description,status}`; code immutable        |
| GET    | `/admin/products?limit=20&offset=N`   | Page-scoped related products                       |

Category codes: 1–64 uppercase letters/digits/underscores/hyphens, first character alphanumeric. Name: nonblank, max 200. Description: null or nonblank, max 2000. Status: ACTIVE or DISABLED. Blank description is sent as null. No deletion endpoint/action. Error messages distinguish 400 validation, 401 authentication, 403 authorization/transport, 404 missing record, 409 conflict, 429 throttling and server/unreachable failures without printing sensitive server details.

`getList` provides Refine's required numeric `total` as a known-row lower bound solely for compatibility. The UI never presents it as an actual total and uses the page size to control Next. No frontend global search/filter, aggregate counts, or server sorting is claimed. Related products require browsing the unfiltered product pages because the existing API has no category filter. No backend changes were made.

## Owner acceptance

1. At 1440 × 900 and 1280 × 720, open Login; check visible labels, keyboard focus and password-manager support. Sign in yourself with the existing administrator credentials.
2. Check real identity, Overview's unavailable aggregates, sidebar collapse/expand, active navigation, breadcrumbs and disabled planned modules.
3. Open Categories. Check the real records, Previous/Next, page-scoped name/code/description search and status filtering, error retry and empty-page behavior.
4. If mutation acceptance is desired, create an explicitly disposable category with a unique code. Edit its name/description and switch ACTIVE ↔ DISABLED. Do not modify existing commercial records. The API does not support deleting this fixture; retain it disabled unless a separate Owner-managed cleanup is approved.
5. Open category details and browse product pages. Confirm the relationship scope warning and actual UUID/code/status/timestamps.
6. Check logout, protected deep links and reload behavior. Revoke a disposable session through existing Owner tooling if testing revocation; the dashboard should return to Login on its next check/request.
7. Capture Login, Overview and Categories at both sizes. Native browser verification and screenshots remain outstanding; no staging login or mutation was performed by the agent.

See [DESIGN.md](DESIGN.md) for the approved specification and [TASK-2.1-REPORT.md](TASK-2.1-REPORT.md) for exact verification evidence and limitations.
