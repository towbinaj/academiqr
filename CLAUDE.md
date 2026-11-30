# AcademiQR v1.1

## Commands
npm run dev       # Vite dev server (port 3000)
npm run build     # Production build to dist/
npm run preview   # Preview production build
npm test          # Unit tests (node:test, tests/*.test.mjs)
npm run test:e2e  # Browser tests (Playwright) against the built dist/, Supabase mocked
npm run check     # Unit tests + build + browser tests (run before pushing)

## Architecture
- Vanilla ES6+ modules, no framework — multi-page app (MPA) via Vite
- Supabase backend: Auth (email + Google OAuth), PostgreSQL, Storage, RLS
- Deployed to GoDaddy cPanel: push to main → GitHub Actions builds from source and FTPs dist/ to public_html/
- dist/ is NOT committed (gitignored); only GitHub Actions builds it for production

## Key Directories
- `src/pages/` — Each page has its own .html/.js/.css (dashboard, editor, library, profile, login, public)
- `src/shared/` — 13 utility modules (auth, state, supabase client, router, etc.)
- `src/components/` — Reusable components (analytics-tab, qr-tab)
- `src/styles/` — CSS custom properties in variables.css, global styles in base.css
- `migrations/` — SQL schema migration files
- `docs/` — architecture.md and state.md (read these for deep context)

## Conventions
- All pages import shared modules from `../../shared/`
- State flows through `state.js` — no global variables
- Auto-save uses debounced saves via `auto-save.js`; pass `capture` to snapshot form values at change time (and `keyOf` for per-item savers) — never read the DOM inside the save callback
- Links use a 3-tier resolution: library default → collection override → display
- Tags are normalized (lowercase, trimmed) via `tag-utils.js`
- Slugs go through `slug-utils.js` (`slugify`; `slugFromField` leaves untouched legacy slugs alone). Renamed slugs are kept in `presentation_data.previous_slugs` (`withPreviousSlug`) and public.js / og.php redirect old short URLs to the current one
- Toast notifications via `toast.js` — never use alert()
- Input sanitization via `security.js` — `escapeHtml` for all innerHTML; on the public page validate theme/link values at render time (`sanitizeCSS*`, `sanitizeLinkHref`) — the API lets users store anything
- Client-side rate limiting via `rate-limit.js` for auth attempts

## URL Patterns
- Public collections: `/u/{username}/{slug}` (Apache rewrite → public.html)
- All authenticated pages: `/src/pages/{page}.html`
- Login: `/` (index.html)

## Database Tables
- `profiles` — user settings, social links (readable by owner, or by anyone if they publish a collection)
- `link_lists` — collections: slug, visibility (public/passkey/private), theme + presentation_data JSONB (`passkey_hash` stays empty: a trigger moves codes to `link_list_secrets`)
- `link_list_secrets` — passkeys, owner-only; the public page gets protected links via the `collection_links(list, code)` RPC
- `link_items` — links with library defaults + per-collection overrides
- `page_views` / `link_clicks` — analytics (inserts validated by RLS, owner-only reads)
- RLS/RPC changes live in `migrations/` and are run by hand in the Supabase SQL editor; keep the app working both before and after a migration

## Watch Out For
- Don't commit dist/ — it's build output. Edit `public/.htaccess` (copied into dist/ by the build); it has security headers and URL rewrite rules
- Browser tests mock Supabase in `tests/e2e/supabase-mock.mjs`; add a test there when fixing a UI bug
- Passkeys are plain-text access codes for presentations, NOT security credentials
- Fonts and icons are bundled via `src/styles/fonts.css` (@fontsource/inter, @fortawesome/fontawesome-free v6: solid + brands only). QR codes use the `qrcode` npm package (lazy-loaded on the QR tab). No CDN scripts/styles remain. `public/404.html` is static (no Vite) — its icons are inline SVG
- Vite 8 config uses 8 MPA entry points — update build.rolldownOptions.input if adding pages
