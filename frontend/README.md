# Shop TNS Admin

React / TypeScript / Vite dashboard with Refine v5, Ant Design and React Router. The same dashboard runs in the browser and in the Tauri 2 shell under `src-tauri/`. The Backend remains in `../backend/` with shared configuration at the repository root.

## Windows startup

See the [Vietnamese operator guide](../docs/operator-guide.md) for SQL readiness, routine Catalog, Source, Commerce and monitoring workflows.

Use the existing PostgreSQL container and start NestJS from `backend/` after loading `%LOCALAPPDATA%\ShopTNS-Staging\load-env.ps1` from the repository root. See the root README for exact commands. Do not recreate the healthy container. Keep `GATEWAY_EXECUTION_MODE=off`. Do not copy that loader or its secrets into this directory. Backend should listen at `http://127.0.0.1:3000` (the backend's default port). If its local port differs, change only the fixed loopback proxy target in `vite.config.ts`.

In a separate PowerShell terminal:

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd ci
npm.cmd run dev
```

Open **http://127.0.0.1:5173/** and sign in. The dashboard requires the Task 2.6 backend and migrations through 040. `npm.cmd` avoids PowerShell's script execution restriction on npm.ps1. Vite binds only to 127.0.0.1 with a strict port and proxies only `/admin` to the fixed loopback backend.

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

The example uses a placeholder origin. Production browser CORS must explicitly authorize the deployed frontend origin through a separately reviewed deployment configuration. `vite preview` requires a configured API origin. `VITE_*` values are public build-time configuration. Desktop uses its own saved connection profile.

## Desktop commands

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run tauri dev
npm.cmd run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

Run from `frontend/`. Native development starts Vite for the UI. The Windows release bundles `dist/` and runs with its own window. macOS uses the same assets and connection UI with a native `.app` and `.dmg`. [Toolchains, connection profiles and acceptance](../docs/task-2.7-desktop-application.md)

The Owner signed in to the installed Windows app against staging and verified Overview, Settings and the local server profile. The updated Windows installer includes the shared Settings fix. Cards give values a dedicated column and stack labels above values when the card narrows. Installed operation with Vite stopped and session reset after restart remain separate acceptance checks. [Windows closeout](../docs/task-2.7-desktop-application.md)

## Authentication and API

All traffic uses `src/api/client.ts` and typed wire contracts. The browser uses fetch and Desktop uses a scoped Rust command. Session credentials exist only in memory. Reload, a new browser tab or a Desktop server switch requires login. Expiry follows `expiresAt`. Protected pages check identity on entry, window focus and every 60 seconds. API 401 clears memory and redirects. API 403 retains the session and reports access denial. Logout calls the backend to revoke the current session and displays failures so the operator can retry.


Catalog uses the shared data provider and TanStack Query inside Refine. Keys scope records to the administrator session, resource, parent, filters and page. Writes refresh affected reads. Error messages distinguish validation, authentication, authorization, missing records, conflicts, throttling and network or server failures.

## Catalog workspace

| Dashboard route | Operations |
| --- | --- |
| `/catalog/categories` | Search and filter the full collection, create and edit categories, and open the paginated Related products list and its filtered Products view. |
| `/catalog/products` | Search by name, code or description. Filter by category and status. Create products in active categories, edit supported metadata, and open a Product detail route. |
| `/catalog/products/:productId` | General, Service Tiers and Plans tabs. Historical explicit model rights appear in the relevant Plan Version detail. |
| `/catalog/tiers` | Choose a Product to read, create or edit tiers and configure required capabilities and allowance/reset references. |
| `/catalog/plans` and `/catalog/plans/:planId` | Choose a Product, optionally filter by tier/status, create a Subscription plan from its service tier and exact duration, edit name/status, view inventory and publish or retire versions. |

Category, Product and Service Tier forms submit names and relationships. Catalog list GETs opt into `includeTotal=true`. Previous/Next uses the filtered total and the API offset bound. Selectors read successive pages for their scope. Duration accepts whole days, hours, minutes or seconds, up to 315360000 seconds inclusive. For a mixed duration, enter the total in seconds. The dashboard keeps an automatic creation reference in the existing Plan Code field and suggests an editable name from the tier and duration. Create Plan offers immediate initial publication with the exact XTR price, enabled by default. Publish new version reviews the Product, Service Tier, exact duration and XTR amount for later changes. Copy Plan ID from the first Plan detail row or Plan Version ID from the first row of the exact Version drawer. Eligible model access is inherited from the assigned Source. The API publishes directly and retires the prior version. Existing subscriptions retain their original terms.

Inventory shows the public allowance-unit count, evaluation time, evaluated version and purchase state from the API. Zero, unavailable and inapplicable have distinct displays. Historical Credit plans are read-only when opened by ID and excluded from the subscription list.

## Supply workspace

| Dashboard route | Operations |
| --- | --- |
| `/sources` | Search and filter Source records, inspect independently evaluated allowance status and import a credential. |
| `/sources/:sourceId` | Inspect metadata, fetch read-only upstream model IDs, check compatibility for a Plan Version, review profiles and evidence, and see the canonical allowance claim and assigned subscription. |
| `/suppliers` | Browse externally purchased Sources and filter by exact supplier reference. |

Import uses live Category, Product and Service Tier options and a free-text Base URL. **Validate & Save Source** discovers models and requires one completed Responses test, which may consume upstream allowance. Choose a reported model when prompted. The API key stays masked in the open drawer and clears on successful save. A saved Source can remain under review with zero sellable stock. Fetch Models refreshes upstream observations on demand. Eligibility and history show the separate Owner review and Plan inventory. Disabling a Source requires confirmation and can interrupt customer requests.

## Customers and commerce

| Dashboard route | Operations |
| --- | --- |
| `/customers` and `/customers/:customerId` | Search, filter and page the account list. Create by name, edit the name, enable or disable access, and open customer-scoped package, key, commerce and Source tabs. The Subscriptions tab supports complimentary grants with named package selection, server-side eligibility, confirmation, same-operation retry and one-time key copy. |
| `/subscriptions` | Filter and open purchased versions, model access, dedicated allocations and package relationships. Revoke with a reason. |
| `/keys` | Browse by customer or lifecycle state. Customer detail supports additional Universal issuance, one-time copy and advanced routing settings where supported. The package key scope is fixed. |
| `/orders` | Follow orders, verified payments, delivered allocations, obligations and reservation claims. Synthetic and internal acceptance badges identify fixture records. |

Key plaintext is held only in the issuance view and cleared on dismissal. After an ambiguous outcome, key metadata refreshes and the dashboard waits for an operator decision. The local Vite runtime shows the loopback Gateway URL. For a deployed build, set the public `VITE_CUSTOMER_GATEWAY_BASE_URL` when it differs from the local endpoint or when Vite is built for preview. The Admin origin and customer Gateway URL can differ. No credential belongs in a `VITE_*` variable.

## Operations workspace

Overview shows current business indicators alongside date-scoped verified revenue and Gateway activity. Usage & Executions contains server-side analytics and paginated execution history. Filter by provenance to distinguish internal acceptance, synthetic fixtures and commercial activity. Open an execution or audit event to copy stored identifiers and follow the related records. Dashboard dates, time labels and day buckets use Asia/Ho_Chi_Minh. API timestamps keep their existing UTC or explicit offsets.

Source Inventory includes passive execution health. Open the Source's Health tab for execution, discovery and validation evidence. Settings displays effective Gateway mode, readiness and limits from the backend. Use the [Task 2.5 Owner checklist](../docs/task-2.5-operations-monitoring.md#owner-rollout-and-acceptance) to verify Operations using existing records.

## Owner acceptance

Follow the [Task 2.4 Owner rollout and acceptance workflow](../docs/task-2.4-customers-commerce-management.md#owner-rollout-and-startup). The wire contract is in the [Admin API contract](../docs/admin-api-contract.md#source-inventory-and-compatibility). [DESIGN.md](DESIGN.md) describes the UI conventions.
