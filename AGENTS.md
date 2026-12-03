# Application boundaries

- One repository. Backend is `backend/`; dashboard is `frontend/`. Run npm commands from the relevant application directory. No root workspace package.
- Root `docker-compose.yml` owns the existing PostgreSQL service and `cockpit-api-server_postgres_data` volume mounted at `/var/lib/postgresql`. Preserve this identity; never recreate/reset staging or use `down -v`/prune as routine verification.
- Private `.env` and `.env.admin`, plus their examples, stay at the repository root. Do not print, duplicate, stage or package secrets. The external `%LOCALAPPDATA%\ShopTNS-Staging\load-env.ps1` is Owner-managed; load it from the root, then change to `backend/`.
- Backend commands, fixtures, deploy assets and release packaging are independent of frontend tooling. Preserve applied migrations 001–027 byte-for-byte, including Git attributes. Use disposable databases for tests; no staging migrations or live supplier calls without explicit authorization.
- New Catalog subscription versions inherit compatible model access from their dedicated Source. Historical explicit rights stay immutable. Keep Source permission, protocol evidence and canonical allowance checks in place.
- Preserve accepted auth, subscription rights/expiry, dedicated Source allowance/allocation, Gateway protocol/transport, Commerce/fulfillment, Usage and privilege rules. Historical Credit behavior is not a replacement billing model. Gateway execution remains `off` by default.
- Frontend uses real Admin API contracts, memory-only sessions, centralized HTTP, page-scoped filters and truthful unavailable reporting. Preserve warm neutral design, local fonts, loopback ports 3000/5173 and planned-module semantics. Do not widen CORS or add fictional data/actions.
- `.agents/skills/` stays local and untracked pending licensing review. Do not stage it incidentally.
- Shared docs remain in `docs/`; historical acceptance evidence is retained. Use the current startup section in root README and the reorganization report for current paths.
- Future locations only: `frontend/src-tauri/` (Task 2.7), `telegram-bot/` (Task 3), `backend/src/procurement/` (Task 5), optional `storefront/`. Do not scaffold these ahead of their scheduled tasks. Task 2.3 owns ordinary Source inventory and discovery.
