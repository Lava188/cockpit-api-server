# Shop TNS Admin design specification

Authoritative frontend specification for Task 2.1. Implementation uses React and Ant Design, reconstructed from the Owner's Stitch export rather than copied Tailwind markup.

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

There is no reliable total in the current list contract. Previous/Next sends real limit/offset requests. A full page allows Next, which can lead to an empty final page; Previous remains available. At the backend's offset limit, Next is disabled. No numbered total-based pagination or invented global count. Category search and status filtering explicitly apply to the loaded page. Related products are matches within each loaded product page, not a complete category-wide relationship result.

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

Keep UI text in feature modules and common labels in `src/text.ts` as a straightforward localization boundary. All current UI is English. Support password managers and paste. Inputs have visible labels and inline validation; status colors supplement words. Skip link bypasses the full navigation; keyboard focus remains visible. Layout has reduced-motion overrides. Table rows are not clickable surfaces: explicit name and edit buttons are keyboard accessible. Technical identifiers wrap in details; long descriptions are fully readable there.

Do not claim measured browser accessibility or viewport conformance until browser verification is performed. Task 2.1 automated checks exercise jsdom behavior; native browser automation was stopped by the computer-use policy because the active URL could not be established reliably. Screenshots and exact viewport verification remain Owner acceptance items.

## Closeout layout correction

Planned navigation labels use a flex text/badge row with explicit line heights. Expanded menu rows grow from a 32px minimum to accommodate wrapped labels rather than clipping text. Icons and Planned badges are centered; full labels remain in menu titles, including collapsed tooltips. Sidebar content does not shrink to fit a short viewport, and a thin scrollbar remains usable. Layout is the only UI change; planned items remain disabled.
