# Shop TNS Admin · Catalog and Source Inventory

Local React / TypeScript / Vite dashboard with Refine v5, Ant Design and React Router. Backend now lives in `../backend/`; shared configuration remains at the repository root. No Tauri, Rust, new service or database.

## Windows startup

Use the existing PostgreSQL container and start NestJS from `backend/` after loading `%LOCALAPPDATA%\ShopTNS-Staging\load-env.ps1` from the repository root. See the root README for exact commands. Do not recreate the healthy container. Keep `GATEWAY_EXECUTION_MODE=off`. Do not copy that loader or its secrets into this directory. Backend should listen at `http://127.0.0.1:3000` (the backend's default port). If its local port differs, change only the fixed loopback proxy target in `vite.config.ts`.

In a separate PowerShell terminal:

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd ci
npm.cmd run dev
```

Open **http://127.0.0.1:5173/** and sign in. The dashboard requires the Task 2.3 backend and migration 031 for Source lifecycle actions. `npm.cmd` avoids PowerShell's script execution restriction on npm.ps1. Vite binds only to 127.0.0.1 with a strict port and proxies only `/admin` to the fixed loopback backend. No CORS changes are required for development. No arbitrary host proxy.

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


Catalog uses the shared data provider and TanStack Query inside Refine. Keys scope records to the administrator session, resource, parent, filters and page. Writes refresh affected reads. Error messages distinguish validation, authentication, authorization, missing records, conflicts, throttling and network or server failures.

## Catalog workspace

| Dashboard route | Operations |
| --- | --- |
| `/catalog/categories` | Search and filter the full collection, create and edit categories, and open the paginated Related products list and its filtered Products view. |
| `/catalog/products` | Search by name, code or description. Filter by category and status. Create products in active categories, edit supported metadata, and open a Product detail route. |
| `/catalog/products/:productId` | General, Service Tiers and Plans tabs. Historical explicit model rights appear in the relevant Plan Version detail. |
| `/catalog/tiers` | Choose a Product to read, create or edit tiers and configure required capabilities and allowance/reset references. |
| `/catalog/plans` and `/catalog/plans/:planId` | Choose a Product, optionally filter by tier/status, create a Subscription plan from its service tier and exact duration, edit name/status, view inventory and publish or retire versions. |

Catalog list GETs opt into `includeTotal=true`. Previous/Next uses the filtered total and the API offset bound. Selectors read successive pages for their scope. Duration accepts whole days, hours, minutes or seconds, up to 315360000 seconds inclusive. For a mixed duration, enter the total in seconds. The dashboard generates the plan code and derives its initial name from the tier and duration. The name remains editable. Publication reviews the Product, Service Tier, exact duration and whole XTR amount. Eligible model access is inherited from the assigned Source. The API publishes directly and retires the prior version. Existing subscriptions retain their original terms.

Inventory shows the public allowance-unit count, evaluation time, evaluated version and purchase state from the API. Zero, unavailable and inapplicable have distinct displays. Historical Credit plans are read-only when opened by ID and excluded from the subscription list.

## Supply workspace

| Dashboard route | Operations |
| --- | --- |
| `/sources` | Search and filter Source records, inspect independently evaluated allowance status and import a credential. |
| `/sources/:sourceId` | Inspect metadata, fetch read-only upstream model IDs, check compatibility for a Plan Version, review profiles and evidence, and see the canonical allowance claim and assigned subscription. |
| `/suppliers` | Browse externally purchased Sources and filter by exact supplier reference. |

Import uses live Category, Product and Service Tier options and a free-text Base URL. **Validate & Save Source** discovers models and requires one completed Responses test, which may consume upstream allowance. Choose a reported model when prompted. The API key stays masked in the open drawer and clears on successful save. A saved Source can remain under review with zero sellable stock. Fetch Models refreshes upstream observations on demand. Eligibility and history show the separate Owner review and Plan inventory. Disabling a Source requires confirmation and can interrupt customer requests.

## Owner acceptance

Follow the [Task 2.3 Owner acceptance workflow](../docs/task-2.3-source-inventory-model-discovery.md#owner-acceptance-for-source-lifecycle). The wire contract is in the [Admin API contract](../docs/admin-api-contract.md#source-inventory-and-compatibility). [DESIGN.md](DESIGN.md) describes the UI conventions.
