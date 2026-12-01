# AcademiQR v1.1 — Architecture

## Overview

AcademiQR is a link-in-bio platform for academics and conference presenters. Users create themed link collections, generate QR codes, and share them via short URLs. Built as a vanilla JS multi-page app with Supabase backend, deployed to GoDaddy cPanel.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Vanilla ES6+ modules, HTML5, CSS3 (custom properties) |
| Build | Vite 8 (code-splitting, asset hashing, MPA mode) |
| Backend | Supabase (Auth, PostgreSQL, Storage, RLS) |
| Auth | Email/password + Google OAuth via Supabase Auth |
| Hosting | GoDaddy cPanel (Apache) |
| Icons | Font Awesome Free 6 (npm, bundled; solid + brands) |
| Fonts | Inter (@fontsource/inter, self-hosted; used on public/legal pages + analytics chart) |
| QR | qrcode (npm, lazy-loaded on the editor's QR tab) |
| Export | write-excel-file (Excel, lazy-loaded) + built-in CSV writer |
| Drag & Drop | SortableJS (dashboard collection reordering) |
| CI/CD | GitHub Actions: PR checks (audit, unit + Playwright browser tests, build, PHP lint); build + FTP deploy to cPanel on push to main; Dependabot weekly updates |

## Project Structure

```
academiqr-v1/
├── src/
│   ├── pages/
│   │   ├── dashboard.html/js/css  # Collection grid, search, tag filter, drag reorder
│   │   ├── editor.html/js/css     # 3-column collection editor (mobile: bottom tab bar)
│   │   ├── library.html/js/css    # Link library table, bulk ops, pagination
│   │   ├── profile.html/js/css    # User settings, export, delete account
│   │   ├── login.css              # Login page styles (HTML is index.html)
│   │   ├── login.js               # Login/register logic
│   │   ├── public.css             # Public collection view styles
│   │   └── public.js              # Public collection view + analytics
│   ├── shared/
│   │   ├── auth.js                # Auth guard, session check
│   │   ├── auto-save.js           # Debounced auto-save for editor/profile
│   │   ├── image-utils.js         # Compress + upload to Storage
│   │   ├── image-optimize.js      # "Optimize my images" (re-compress old uploads, lazy-loaded)
│   │   ├── link-utils.js          # Link resolution, overrides
│   │   ├── rate-limit.js          # Client-side rate limiting
│   │   ├── router.js              # Client-side page navigation
│   │   ├── security.js            # escapeHtml, URL/colour/gradient sanitizers, clampNumber
│   │   ├── slug-utils.js          # slugify, uniqueSlug, previous_slugs helper
│   │   ├── state.js               # Shared state management
│   │   ├── supabase.js            # Supabase client init + fetchAllRows (1000-row paging)
│   │   ├── tag-utils.js           # Tag normalization, autocomplete, CRUD
│   │   ├── theme-toggle.js        # Dark/light mode
│   │   ├── toast.js               # Toast notification system
│   │   └── utils.js               # General utilities
│   ├── components/
│   │   ├── analytics/analytics-tab.js  # Analytics tab in editor
│   │   └── qr-code/qr-tab.js          # QR code tab in editor
│   └── styles/
│       ├── base.css               # Global styles, nav, shared components
│       └── variables.css          # CSS custom properties, dark mode overrides
├── dist/                          # Built output (gitignored; built by GitHub Actions)
│   ├── index.html                 # Login entry point
│   ├── public.html                # Public collection view
│   ├── privacy.html               # Privacy policy
│   ├── terms.html                 # Terms of service
│   ├── 404.html                   # Error page
│   ├── manifest.json              # PWA manifest
│   ├── sw.js                      # Service worker
│   ├── og.php                     # Open Graph metadata
│   ├── .htaccess                  # Apache routing & security
│   ├── src/pages/*.html           # Authenticated page templates
│   └── assets/                    # Vite-hashed JS/CSS bundles
├── public/                        # Copied into dist/ as-is: .htaccess, og.php, sitemap-collections.php, 404.php/html, manifest, sw.js
├── tests/                         # Unit tests (*.test.mjs) and Playwright browser tests (e2e/)
├── migrations/                    # SQL schema / RLS changes (run in the Supabase SQL editor)
├── docs/                          # Project documentation
├── .github/workflows/deploy.yml   # GitHub Actions FTP auto-deploy
├── CLAUDE.md                      # AI dev instructions
├── DEPLOYMENT_GUIDE.md            # Deploy procedure
└── .env.local                     # Supabase keys (gitignored)
```

## Database Schema (Supabase PostgreSQL)

Column names below are the ones the code uses (check the live schema before writing SQL).

### profiles
| Column | Notes |
|--------|-------|
| id (UUID, PK) | = auth.users.id |
| display_name, bio | |
| username (UNIQUE) | Permanent once set (only set by an explicit Save, after `username_available()` + confirm). Used in short URLs |
| profile_photo | Storage URL; `profile_photo_position` = JSON `{scale, x, y}` |
| social_email, social_website, social_instagram, social_facebook, social_twitter, social_linkedin, social_youtube, social_tiktok, social_snapchat, social_google_scholar, social_orcid, social_researchgate | One column per platform |
| social_order | Array of platform keys (drag-and-drop order) |

Legacy columns (handle, avatar_url, profile_photo_url, background_*, gradient_*, text_color, link_color, button_*) are unused.

### link_lists (collections)
| Column | Notes |
|--------|-------|
| id (UUID, PK), owner_id (→ profiles) | |
| slug | URL slug, unique per owner (the editor refuses duplicates) |
| visibility | `public` (default; NULL treated as public) · `passkey` · `private` |
| passkey_hash | **Always NULL** after `server_side_passkeys.sql`: a trigger moves anything written here into `link_list_secrets`. Before that migration it held the plain-text code |
| theme | JSONB: backgroundType/Color/Image(+X/Y/Scale), gradientText, text/button colours, buttonStyle, border* (borderStyle `thin`/`fill`/`thick`) |
| presentation_data | JSONB: title, conference, location, date, displayTitle, displayConference, tags[], **previous_slugs[]** (old slugs that still resolve) |
| qr_code_data | JSONB: color, bgColor, border*, logo (storage URL; older rows had base64, migrated when the QR tab opens) |
| order_index | Dashboard position |

### link_list_secrets (after `server_side_passkeys.sql`)
| Column | Notes |
|--------|-------|
| list_id (PK, → link_lists, cascade) | |
| passkey | Plain-text presentation access code (not a security credential). RLS: owner only |

### link_items
| Column | Notes |
|--------|-------|
| id (UUID, PK), list_id (→ link_lists) | |
| title, url, image_url | The link's own ("library") values. `url` may be http(s), `mailto:` or `tel:` (see `sanitizeLinkHref`) |
| image_position (JSON `{x, y}`), image_scale | Crop / zoom |
| order_index, is_active | |
| tags | TEXT[] (normalized by `tag-utils.js`) |
| source_link_id (→ link_items, ON DELETE SET NULL), use_library_defaults | A "synced copy" follows its source's title/image. Always points at the original (one hop) |
| custom_overrides | JSONB per-collection title/image/position/scale; wins over everything |

### page_views / link_clicks (analytics)
- `page_views`: list_id, owner_id, session_id, user_agent, device_type, referrer, viewed_at
- `link_clicks`: list_id, owner_id, link_id (NULL for social icons), social_platform, session_id, user_agent, clicked_at
- Inserted by the public page with the anon key; RLS only accepts rows for a non-private collection with its real owner, and a `link_id` from that collection. Only the owner can read them.

### user_themes
Saved appearance / QR themes per user (`theme_type`, `theme_data`).

### Storage
Bucket `link-images`, paths `{userId}/{category}/{uuid}-{timestamp}.{webp|jpg}` with categories `links`, `profiles`, `backgrounds`, `qr-logos`. Images are compressed client-side (`image-utils.js`) before upload; Profile → "Optimize my images" re-compresses older oversized uploads (`image-optimize.js`).

## Page Architecture

Each page is a standalone Vite entry point that lazy-loads its own JS/CSS bundle:

```
Login (index.html) ─── login.js ─── supabase, router, theme-toggle
Dashboard ─────────── dashboard.js ─── supabase, router, theme-toggle, tag-utils, toast, state
Editor ────────────── editor.js ──── supabase, router, image-utils, link-utils, theme-toggle, tag-utils, toast, auto-save, state
Library ───────────── library.js ─── supabase, router, image-utils, link-utils, theme-toggle, tag-utils, toast
Profile ───────────── profile.js ─── supabase, router, image-utils, theme-toggle, toast, auto-save
Public ────────────── public.js ──── supabase, link-utils, security (reads collection + links, records analytics)
```

## URL Routing

| URL Pattern | Resolves To |
|------------|-------------|
| `/` | `index.html` (login) |
| `/src/pages/dashboard.html` | Dashboard |
| `/src/pages/editor.html?id=UUID` | Collection editor |
| `/src/pages/library.html` | Link library |
| `/src/pages/profile.html` | Profile settings |
| `/u/{username}/{slug}` | `.htaccess` serves `public.html` (the path is read by public.js); search/social crawlers get `og.php` (server-rendered title, description, links, JSON-LD) |
| `/u/{username}/{old-slug}` | Renamed collection: found via `presentation_data.previous_slugs`; public.js shows it and rewrites the address bar, og.php answers crawlers with a 301 |
| `/public.html?collection=UUID` | Legacy QR codes (still supported) |
| unknown collection | public.js shows "Collection not found"; og.php returns 404 + noindex (503 if Supabase is unreachable) |

## Authentication Flow

1. User submits email/password or clicks Google OAuth
2. Supabase returns session token
3. Token stored in localStorage via Supabase JS client
4. Each authenticated page checks session on load → redirects to login if expired
5. Rate limiting: 5 attempts/hour with 15-minute lockout (client + server)

## Public Page Data Flow

1. Resolve the collection from the URL (username → profile id → slug, else `previous_slugs`).
2. Read the collection row (theme, presentation data, visibility) and the owner's profile.
3. Links come from the `collection_links(list_id, code)` database function: it returns the active links with library titles/images already resolved, and for a passkey collection only when the code matches (checked on the server, 0.5 s delay on a wrong code). Visitors can't read a passkey/private collection's `link_items` directly. A correct code is remembered for the tab (sessionStorage). Before `server_side_passkeys.sql` is applied the page falls back to reading `link_items` and checking `passkey_hash` in the browser.
4. Render: every theme value is validated at render time (`sanitizeCSSColor/Gradient/Url`, `clampNumber`) and every attribute escaped, because any user can write any theme JSON to their own collection through the API. Link hrefs go through `sanitizeLinkHref`, social links through `sanitizeUrl` / `sanitizeEmailHref`.
5. Record a page view; link and social clicks (including middle-clicks) are recorded too. The editor's live preview embeds the same page (`public.html?preview=1`), fed by postMessage, and records nothing.

## Link Resolution Logic

Links support a 3-tier override system:

1. **Custom overrides** (`custom_overrides` JSONB) — per-collection title/image
2. **Library defaults** (`use_library_defaults` = true) — inherit from `source_link_id`
3. **Canonical values** — the link's own `title` and `image_url` columns

Resolution order: custom_overrides → source link (if use_library_defaults) → own columns.

Deleting a link (or a collection) first copies the current title/image into the synced copies that follow it (`detachDependentLinks`), so they don't fall back to an old snapshot; the confirm dialog says how many collections use it. Duplicating a collection keeps the links' library connections, overrides, framing and tags. The Library shows "+N collections" on links others follow and "synced copy" on copies.

## Tag System

Tags are stored in two places:
- **Collections**: `presentation_data.tags[]` in `link_lists` (JSONB array)
- **Links**: `tags` column in `link_items` (TEXT[] Postgres array)

Tags are normalized (`normalizeTag`): lowercase, accents stripped, any script's letters/digits kept, everything else collapsed to single hyphens. The autocomplete pool is built dynamically from all existing tags across the user's collections and links. Dashboard supports filtering by tag (disables drag-and-drop while filtered).

## Deployment Pipeline

```
PR opened
  → CI: npm audit, unit tests, build, php -l, Playwright browser tests
PR merged to main
  → GitHub Actions: npm ci && npm test && npm run build
  → FTPs dist/ to public_html/ via deploy@academiqr.com
```

Fully automated — no manual cPanel steps needed. See `DEPLOYMENT_GUIDE.md` for details.

## Caching Strategy

- **Hashed assets** (JS/CSS): Cache-Control max-age 1 year
- **HTML pages**: No cache (immediate updates on deploy)
- **Service Worker**: Cache-first for static assets, network-first for HTML

## Security

- **CSP** (meta tag per page): scripts from self only on the public page (no inline script or handlers; image fallbacks use listeners); the signed-in pages still allow inline script. Images from any https source; connections to self + Supabase. `X-Frame-Options: SAMEORIGIN` and HSTS in `.htaccess`.
- **Rendering**: one quote-safe `escapeHtml` (security.js) for all innerHTML; theme/link/social values validated at render time on the public page (see Public Page Data Flow).
- **RLS** (see `migrations/`): profiles readable by the owner, or by anyone when they own a non-private collection (`restrict_public_profiles.sql`); link_items readable by the owner, or by anyone for public collections; passkeys owner-only (`server_side_passkeys.sql`); analytics inserts validated, reads owner-only (`restrict_analytics_inserts.sql`). `username_available()`, `collection_links()` and `link_belongs_to_list()` are SECURITY DEFINER helpers that return only what they must.
- **Passkeys** are shared presentation access codes, not passwords: stored in plain text (owner-readable), checked on the server; 10 wrong codes per visitor per collection in 10 minutes → locked for a while (`passkey_failures`). The passkey trigger only acts for the collection's owner (`security_fixes.sql`).
- **Usernames** can't change once set and must match `^[a-z0-9-]{3,30}$` (database trigger + constraint). **Storage** bucket `link-images` accepts images only, ≤ 5 MB.
- **Deploy** uses FTPS with the deploy action pinned to a commit; workflows have read-only `permissions`.
- **Auth**: Supabase JS client with the **PKCE** flow (sign-in links only work in the browser that started them; `#access_token` links are ignored). The session is kept in localStorage with "Remember me", otherwise in sessionStorage (`supabase.js` storage adapter); sign-out clears local data even offline. Client-side lockout per email (5 failures → 15 min) plus the server-side rate-limit function. Unconfirmed emails get a "confirm your email / resend" message instead of "invalid password".

## Testing

- `npm test`: unit tests (node:test) for pure modules: auto-save, slug-utils, security, tag-utils.
- `npm run test:e2e`: Playwright against the built `dist/` (served by `tests/e2e/server.mjs`, which applies the `/u/` rewrite), with Supabase mocked in `tests/e2e/supabase-mock.mjs` (tables, writes, storage, auth, and the RPCs). Includes axe accessibility checks. Locally, point `PW_CHROMIUM_PATH` at an existing Chromium.
- `npm run check` runs both plus the build; CI runs them on every PR.
