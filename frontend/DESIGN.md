# Shop TNS Admin design specification

Authoritative frontend specification for Shop TNS Admin. Implementation uses React and Ant Design and follows the Owner's Stitch export.

## References and decisions

Reviewed `D:\Shop_TNS_Design\stitch_shop_tns_admin_interface\shop_tns_admin_design_system.md` and the six `code.html` exports: Overview, Login, Category Management, Product & Plan Management, Source Inventory, Customer Detail. Shared patterns retained: warm layered surfaces, compact navigation, hairline table dividers, restrained typography, technical identifiers in monospace, inline statuses, side drawers for operational detail/editing. The referenced components directory was absent; Ant Design supplies the component behavior.

Prototype business data and actions are not requirements. Login uses a login identifier, not an email-only field. Categories use immutable `code`, editable `name`, nullable `description`, and `ACTIVE`/`DISABLED` status. No storefront, draft, archive, icon or ordering fields. No invented health badges, revenue, provider names or availability. Overview aggregates remain explicitly unavailable until reporting integration in Task 2.5.

## Tokens

| Semantic role              | Value     |
| -------------------------- | --------- |
| App canvas                 | `#F1F0EC` |
| Content                    | `#FAF8F4` |
| Sidebar                    | `#E9E8E3` |
| Elevated                   | `#F6F5F1` |
| Structural border          | `#DCDDD7` |
| Text                       | `#252B35` |
| Secondary                  | `#606875` |
| Primary / focus            | `#3158C6` |
| Success                    | `#287D50` |
| Warning                    | `#A86B17` |
| Error                      | `#B93838` |
| Interactive input boundary | `#858A92` |

Ant Design theme tokens live in `src/theme.ts`; global layout variables live in `src/styles.css`. Structural borders need not indicate interactive controls. Stronger input boundaries distinguish controls against light surfaces; focus is a 2px cobalt outline with 2px offset. Warning alert text uses the theme's dark foreground rather than small amber text on a pale background. Status tags always include text.

Inter 400/500/600 is bundled through Fontsource; JetBrains Mono 400 is bundled for identifiers. Both carry SIL Open Font License 1.1, copied to `licenses/`. No runtime font CDN. Fallbacks are Segoe UI / sans-serif and Consolas / monospace. Include Vietnamese font subsets for future localization. Interface defaults to 13px with 12px secondary metadata, 16px section headings and 22px page titles, following the Owner's compact desktop requirement. Numeric metadata uses tabular figures.

## Layout and components

Desktop targets: 1440 × 900 and 1280 × 720. Sidebar 228px expanded / 60px collapsed; header 48px; workspace padding 24px. Sidebar scrolls independently when vertical space is limited; the main workspace scrolls naturally. Tables scroll within their own horizontal boundary rather than forcing the document wide. Controls are 32px and table rows approximately 40px. Radius: 6px controls and panels, 8px login. Avoid gradients, decorative illustration, glass, large shadows and animation.

`Shell`, `PageTitle`, `StatusTag`, `ErrorState`, `Pager` are reusable. Planned navigation is disabled and explicitly labeled. Available items have active state; breadcrumbs establish location. Expanded sidebar includes identity from `/admin/auth/me`, and the header provides logout. Catalog details use deep links and a closable Ant Design drawer. Drawers provide keyboard focus management and Escape/cancel, except while a save is in flight. Mutation errors retain entered values. Disabling categories includes an availability warning.

Catalog lists request filtered totals and use Previous/Next with real limit/offset requests. Search and supported filters apply to the server collection. Product detail uses route-addressable General, Service Tiers and Plans tabs. Service Tiers and Plans & Pricing use a Product selector for product-scoped collections. Plan creation suggests an editable name from the service tier and duration. Initial publication is on by default and takes an exact XTR price. Recovery separates Plan creation from version publication. Plan publication uses a drawer with a terms review before confirmation. The review shows the Product, Service Tier, exact price and duration, and the Source inheritance policy. Version detail shows any historical explicit model rights read-only. Inventory displays the evaluated stock and purchase state returned by the API.

Source Inventory follows the Stitch table, filter and import patterns. The table gives Source status and allowance separate columns. The import drawer retains visible labels and inline validation while the detail route groups connection, discovery, eligibility and allocation. The Models view uses a read-only identifier table and preserves a labeled previous observation after an unsuccessful refresh. Compatibility reasons and existing evidence actions sit in the Eligibility & history tab. The Suppliers view uses actual recorded references from externally purchased Sources.

## UI/UX Pro Max review

Read installed `.agents/skills/ui-ux-pro-max/SKILL.md` and accompanying search/core/design-system scripts before running local Python searches. No installers or external design packages used.

Queries run:

```powershell
python .agents/skills/ui-ux-pro-max/scripts/search.py "enterprise admin neutral desktop" --design-system -p "Shop TNS Admin"
python .agents/skills/ui-ux-pro-max/scripts/search.py "table forms keyboard error feedback navigation" --domain ux --max-results 5
python .agents/skills/ui-ux-pro-max/scripts/search.py "form error focus" --stack react --max-results 3
```

Accepted recommendations: Inter, restrained functional layout, visible keyboard focus, contrast, inline form errors, labeled controls, recoverable errors, modal focus behavior, async feedback, reduced motion, skip navigation. Rejected the generator's marketing hero/CTA composition, orange accent and runtime Google Fonts import: they conflict with the approved enterprise reference. Native mobile target-size rules are not substituted for desktop web guidance. No generic generated design output is persisted as an alternate specification.

## Accessibility and content

Keep UI text in feature modules and common labels in `src/text.ts` as a straightforward localization boundary. All current UI is English. Support password managers and paste. Inputs have visible labels and inline validation; status colors supplement words. Skip link bypasses the full navigation; keyboard focus remains visible. Layout has reduced-motion overrides. Table rows are not clickable surfaces: explicit name and edit buttons are keyboard accessible. Detail views show identifiers inline in the existing information rows, with wrapping UUIDs and labeled copy icons. Long descriptions are fully readable in their business details.

Task 2.1 browser verification remained pending at closeout. Task 2.2 checked the Catalog layout and controls in Chrome at both desktop target sizes using fixtures. See the [Task 2.2 report](../docs/task-2.2-catalog-management.md) for coverage. Live staging acceptance remains with the Owner.

## Closeout layout correction

Planned navigation labels use a flex text/badge row with explicit line heights. Expanded menu rows grow from a 32px minimum to accommodate wrapped labels rather than clipping text. Icons and Planned badges are centered; full labels remain in menu titles, including collapsed tooltips. Sidebar content does not shrink to fit a short viewport, and a thin scrollbar remains usable. Layout is the only UI change; planned items remain disabled.

## Customers and Commerce

Task 2.4 extends the existing compact Ant Design tables, bordered detail rows and drawer actions. Customer tabs keep related records scoped to the selected account. The sidebar opens all four implemented modules. Commerce shows separate payment and fulfillment states and labels synthetic payment records. Supported destructive access changes use a confirmation or required revocation reason. The one-time key dialog uses explicit copy and clears its value on dismissal.
