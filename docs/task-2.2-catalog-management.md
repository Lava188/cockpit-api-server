# Shop TNS Admin · Task 2.2 Catalog Management

## Baseline

Work started on a clean `main` at `51a56685a5e7a8f866427902e560b95bbd410508`. The expected security checkpoint `22a31a56b76e11d78645b9294245afe0add981fb` is its parent. The intervening commit already tracked 172 paths under `.agents/skills/`. This task left that pre-existing Git state intact.

## Catalog operations and contracts

All paths below use the `/admin` prefix and the existing Admin session and transport guards. See the [Admin API contract](admin-api-contract.md#product-catalog) for request and response fields, status codes and bounds.

| Module | Dashboard workflow | API |
| --- | --- | --- |
| Categories | Search name, code and description. Filter by status. Create and edit categories, then inspect Related products or open the category-filtered Products view. | GET/POST `/categories`, GET/PATCH `/categories/:categoryId` |
| Products | Search and filter by category/status. Create under an active category. Edit name, description, status or category. Product detail links to General, Models, Service Tiers and Plans. | GET/POST `/products`, GET/PATCH `/products/:productId` |
| Product Models | Inspect configured identity and protocol, add a model and edit its status. Select the model from its Product list. | GET/POST `/products/:productId/models`, PATCH `/products/:productId/models/:modelId` |
| Service Tiers | Choose a Product from the overall Tier screen or open its Tier tab. Create, inspect and edit tiers, including required capabilities and allowance/reset references. Open the Plans view scoped to a tier. | GET/POST `/products/:productId/service-tiers`, GET/PATCH `/products/:productId/service-tiers/:tierId` |
| Plans & Pricing | Choose a Product and filter by tier or status. Create a subscription plan with an exact duration, edit name/status and inspect its current catalog-eligible version. The list shows published sequence and currency. | GET/POST `/products/:productId/plans`, GET/PATCH `/plans/:planId` |
| Plan Versions | Review exact XTR, duration and model rights before publishing. Inspect read-only version terms, timestamps and tier snapshots. Retire a published version with confirmation. | GET/POST `/plans/:planId/versions`, GET `/plans/:planId/versions/:versionId`, POST `/plans/:planId/versions/:versionId/retire` |
| Inventory | Read the eligible public allowance count, evaluated version, evaluation time and purchase state. Show zero, unavailable and inapplicable states. | GET `/plans/:planId/inventory` |

Six Catalog list endpoints support opt-in `includeTotal=true`. Default responses retain `data`, `limit` and `offset`. The opt-in count and slice use a single SQL snapshot with the same parameterized filters. A page past the last row still returns the filtered total. Category and product searches are literal, case-insensitive substring searches. The Plan list adds publication fields only on opt-in and keeps the existing meaning of `current_version_id`. No database schema change was required.

The frontend uses the existing data provider, TanStack Query within Refine and the central HTTP client. Filters, parent scopes, pages and administrator sessions have distinct cache keys. Writes refresh affected Catalog and availability reads. Selectors follow successive API pages and report an error if the API offset bound prevents loading the entire collection.

Only `OPENAI_RESPONSES` is supported for model creation. The model write contract permits status updates and provides no standalone model detail GET. Tier requirements hold capability and allowance/reset references. Model rights belong to Plan Versions. Plan duration and tier are fixed at creation. Publication creates a new version and retires the previous one while existing subscriptions retain their terms. Historical Credit plans can be inspected via a direct link. Catalog publication, public inventory and commerce availability each reflect their own API rules.

## UI review

Read the installed UI/UX Pro Max skill and inspected `search.py` and its local search dependencies before running the following local command.

```powershell
python -B .agents/skills/ui-ux-pro-max/scripts/search.py "table keyboard navigation filter form error deep link" --domain ux --max-results 8
```

Applied product/tier/version deep links, explicit keyboard-operable actions, validation focus and announced errors, visible save feedback and contained table overflow. Kept the approved warm-neutral Ant Design theme and local fonts. Chrome review exposed word breaks in drawer labels and a stale model dropdown during publication review. Adjusted label widths and closed the dropdown before showing the review.

## Verification

- Backend `npm.cmd run build` passed. The focused `node --test --test-concurrency=1 test/subscription-catalog.test.cjs` passed 14 tests on disposable embedded PostgreSQL. Coverage includes authorization, validation, default API compatibility, totals and filters, exact prices, zero fixture stock, concurrent publication and immutable historical rights.
- Frontend `npm.cmd run typecheck`, `npm.cmd run build` and `npm.cmd test` passed. The 39 fixture tests cover the original workflows and new Catalog filters, selector pagination, hierarchy, forms, exact pricing, publication conflict/recovery, inventory states and session cache isolation. Vite reports a production JavaScript chunk above 500 kB.
- Chrome headless with the production build and a local fixture API passed at **1440 × 900** and **1280 × 720**. Exercised fixture login, expanded and collapsed sidebar navigation, Category → filtered Products, tables, Product tabs, drawers, forms, publication review, version detail and fixture inventory. Checked viewport overflow and inspected captured screens, including long product and model labels.
- Migrations 001–027 match the accepted Git blobs and all 27 SHA-256 values recorded at Task 2.1. Git attributes match the accepted checkpoint. `git diff --check` passed.
- Browser and automated tests used fixtures. Live Owner sign-in, staging mutations and publication, and live stock verification remain Owner acceptance items. No live supplier calls were made.

## Owner acceptance

1. Follow the [root Windows startup commands](../README.md#current-application-layout-and-windows-startup) and build/restart the backend from this checkout before opening the dashboard. Ports remain 3000/5173 on loopback. Keep Gateway execution `off` and use the existing PostgreSQL service. Startup commands are unchanged and no migration is required.
2. Open `http://127.0.0.1:5173/` and sign in with your administrator credentials. Check both sidebar states, planned modules and category search/status/pagination. Open a category and follow **View filtered products**.
3. For write acceptance, create an explicitly disposable active Category and Product with unique codes. Edit their names and descriptions, test status changes, and verify that Product category changes require an active target. Restore the fixture to active for subsequent steps.
4. Open the Product’s **Models** tab. Add a unique model identifier and test its status action. Keep it active for publication. Under **Service Tiers**, create a tier and inspect/edit its requirements. Open the tier’s Plans link and confirm the filter.
5. Create a disposable active plan in that tier. Enter a duration using the desired unit or enter exact seconds for a mixed duration. Check the rendered duration and supported name/status editing.
6. Publish a first version after confirming the XTR amount, duration and model rights. Publish a second version with a changed price or rights. Check the first version is retired and still displays its original terms. Verify the latest version’s displayed identifiers, timestamps and snapshot.
7. Read and refresh **Plan inventory**. Check the displayed evaluation time, version, allowance units and purchase state. Use the API result as the source of truth. Retire the fixture’s final published version and set the disposable plan to Retired. Disable the disposable model, tier, product and category. The Catalog API does not delete these fixtures.
8. Log out, try a protected deep link, and verify that reload or a new tab asks for sign-in again.

## Changed files and review state

- The backend changes are in `backend/src/catalog/catalog.ts` and `backend/test/subscription-catalog.test.cjs`.
- Shell and shared integration changes are in `App.tsx`, `api/{client.ts,client.test.ts,contracts.ts}`, `providers/data.ts`, `components/{Shell.tsx,shared.tsx}`, `styles.css` and `text.ts` under `frontend/src/`.
- Feature changes are in `frontend/src/features/{Categories.tsx,Overview.tsx,workflows.test.tsx}`. New files under `frontend/src/features/catalog/` are `Products.tsx`, `Models.tsx`, `Tiers.tsx`, `Plans.tsx`, `Versions.tsx`, `queries.ts`, `shared.tsx`, `terms.ts` and `catalog.test.tsx`.
- Updated documentation includes `README.md`, `frontend/README.md`, `frontend/DESIGN.md`, `docs/admin-api-contract.md` and this report.

Final Git status on `main` is 18 modified tracked files and 10 new untracked files, all for Task 2.2. The index is empty of task changes. No commit, push or review ZIP was created. The module is ready for Owner review and live dashboard acceptance.
