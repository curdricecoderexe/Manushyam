# Manushyam

Ayurvedic anti-hair-fall e-commerce store.

| Folder | What |
|---|---|
| `FE/` | React 19 + Vite + Tailwind storefront and admin panel |
| `BE/` | Express 5 + MongoDB (Mongoose) API |

## Run locally

```bash
brew services start mongodb-community   # local MongoDB on localhost:27017 (one-time replica-set setup below)

cd BE && cp .env.example .env        # fill in the three secrets (command in the file) and the Gmail SMTP login
npm install && npm run seed && npm run dev   # API on http://localhost:5001  (GET /health; 5000 is taken by macOS AirPlay)

cd ../FE && npm install && npm run dev   # store on http://localhost:5173
```

To keep admin-panel edits in git, `npm run catalog:export` in `BE` writes the database's products, homepage slides, FAQs, policy pages and settings into `BE/Data/catalogSeed.js` (no cost prices, orders or customer data). Use `MONGODB_URI="<live uri>" npm run catalog:export` for the live store, then check `git diff`.

`npm run seed` only adds FAQs to an empty store. On one that already has some, run `npm run faqs:add` once in `BE` to add the missing launch FAQs (existing ones are not changed).

MongoDB must run as a single-node replica set because orders use transactions. One-time setup: add

```yaml
replication:
  replSetName: rs0
```

to `/opt/homebrew/etc/mongod.conf`, run `brew services restart mongodb-community`, then `mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'`.

Email goes out through Gmail SMTP: set `SMTP_USER` (the Gmail address) and `SMTP_PASS` (a Google App Password) in `BE/.env`. While they are empty, emails and sign-in codes are printed in the API log.

Staff and admins sign in at `/admin-login#<ADMIN_LOGIN_KEY>` (set the key in `BE/.env`; required in production). While it is set, the normal `/login` page refuses team accounts and signed-out visits to `/admin` show the 404 page. Without it (local dev) team accounts use `/login`.

`/styleguide` (dev only) shows every design token and component.

## Checks

```bash
cd BE && npm run lint && npm test    # API tests use an in-memory MongoDB replica set
cd FE && npm run lint && npm test && npm run build
```

CI (`.github/workflows/ci.yml`) runs the same checks plus `npm audit`, Semgrep and CodeQL on every push and PR.

## Progress

- [x] M0 Foundation — API core (env validation, security headers, CORS allow-list, rate limits, NoSQL-injection guard, request IDs, error handler, `/health`, graceful shutdown), CI
- [x] M1 Design system & app shell — Tailwind tokens, UI components, header/footer/WhatsApp, intro loader, admin shell, routing, 404, styleguide
- [x] M2 Auth & accounts — sign-up/sign-in with emailed 6-digit code, rotating refresh-token sessions with reuse detection, account lockout, password reset, profile, change password, sign out everywhere, saved addresses; sign-in, register, reset and account screens
  - Dev without SMTP: OTP codes are printed in the API log (set `SMTP_USER` and `SMTP_PASS` to send them through Gmail)
- [x] M3 Catalogue, search & content pages — product catalogue API (variants, prices in paise, hidden cost fields), search with typo tolerance + autocomplete, staff/admin product & stock management, admin CMS (hero slides, FAQs, policy pages, site settings), image uploads (5 MB, real-image check, saved on the API server under `UPLOAD_DIR` and served at `/uploads`); Home, Solutions (URL filters, mobile drawer), Product detail (gallery + zoom, tabs, related, recently viewed, structured data), Search, About, How it Works & Ingredients, FAQ, Policies
  - Load the launch catalogue and content: `cd BE && npm run seed` (safe to re-run; never overwrites admin edits)
  - Local test logins (admin, staff, customer): `cd BE && npm run seed:dev-users` — creates admin@example.com, staff@example.com and customer@example.com and prints their password (random, or `DEV_SEED_PASSWORD` from your local `BE/.env`); development only, re-running resets them
- [x] M4 Cart, wishlist & coupons — server-priced cart (guests in the browser, merged into the account on sign-in), stock and quantity checks, mini cart drawer, cart page with upsell and FAQs, account wishlist with hearts and move-to-cart, coupons (percentage/flat, minimum order, dates, usage limits, one per customer) with race-safe reserve/confirm/release for checkout, admin coupon API
- [x] M5 Checkout, payments & orders — 4-step checkout (address → delivery → payment → review), PIN-code delivery quotes (admin PIN rules + store settings + Shiprocket serviceability), orders placed in one transaction with an idempotency key (server prices, stock taken atomically, coupon claimed), Razorpay (on-demand checkout script, signature check, signed webhooks with event de-dup, abandon releases stock, late payments revived or auto-refunded), Cash on Delivery confirmed by an emailed code (COD limit/fee), order state machine, customer cancel before packing, admin refunds (Razorpay or recorded COD payout), Shiprocket booking on "packed" + tracking webhook + hourly sync, GST invoice PDF, queued order emails; order success/failure pages, My orders + order detail (timeline, courier scans, invoice, cancel), public Track Order page, PIN check on the product page
  - Cron (Render): `POST /api/cron/cleanup`, `POST /api/cron/webhooks-retry` and `POST /api/cron/security-detect` every 5 min, `POST /api/cron/sync-shipments` hourly, header `x-cron-secret: $CRON_SECRET`
  - India Post (optional second partner, `INDIAPOST_*` in `BE/.env.example`): chosen per order when packing, and the fallback for PIN codes Shiprocket's couriers don't serve. Article numbers from the allotted series or scanned, 4×6 label with barcode. With a contract customer ID it also uploads bookings, quotes postage and syncs tracking hourly (built from the DoP "Integration with Bulk Customers" v6.1 document, 2021 — not yet tested against India Post; confirm the URLs and upload format with them first)
  - Without Razorpay keys checkout offers COD only; without Shiprocket, delivery is quoted from admin PIN rules and AWBs are entered manually
- [x] M6 Reviews, blog & content engagement — verified-purchase reviews (one per order + product after delivery, length limits, display names like "Priya S.", product rating recalculated, admin hide/delete), blog CMS API (HTML sanitised on the server with a strict allow-list, categories, one featured article, drafts and scheduled publishing, read time, SEO fields), double opt-in newsletter with signed unsubscribe links, contact form (stored, emailed to support with reply-to, acknowledgement to sender, honeypot, rate limit, Cloudflare Turnstile); Blogs & Reviews page (slide 9), article page with Article structured data, Contact page (slide 10), reviews on the product page, "Write a review" on delivered orders, newsletter confirm/unsubscribe pages, footer signup wired up
  - Load the launch articles: `cd BE && npm run seed` (adds 6 categories + 6 articles; never overwrites edits)
  - The admin editor screens (TipTap) arrive with the admin panel (M8–M9); the APIs are ready
- [x] M7 Notifications & live support chat — in-app notifications (bell in the header and admin sidebar, polled every 30 s plus live push; account notifications page) for order confirmations, shipping, delivery, cancellations, refunds and new orders for staff; Socket.IO server (JWT handshake, session re-checked on every event, chat rooms only for the customer or the right staff, 10-message burst then 1/s per socket, 2000-character messages, sender always from the session, optional Redis adapter for multiple instances); support chat lifecycle (start/resume, history, close/reopen, staff queue → accept → active, admins see every chat); customer chat widget next to the WhatsApp button (also opens from an order page); staff Support desk at /admin/support
  - The chat button opens an FAQ assistant first (`FE/src/lib/faqBot.js`): it only repeats published FAQs (Admin → Content → FAQs), and hands anything else to live chat, the support line (`VITE_SUPPORT_PHONE`) or WhatsApp
  - Dev: the Vite proxy forwards `/socket.io` (WebSockets) to the API, like `/api`
- [x] M8 Staff panel — dashboard (orders to process / packed / in transit / needing attention, waiting chats, 7-day confirmed-orders chart in India time, variant-level stock health with a restock list; order value only for admins), Orders (search, status and payment filters in the URL, side panel with only the allowed next steps, Shiprocket booking with retry and label printing or manual AWB entry, GST invoice, Google Maps link, history; cancel and refund for admins only), Inventory (search, inline stock editing, Excel export loaded on demand, product editor with variants, images, page content, SEO and admin-only cost fields), Support desk, phone-friendly admin menu; staff permissions enforced on the server and covered by a test matrix
- [x] M9 Admin panel — Users (search/filters, create with an emailed set-your-password invite, change role, activate/deactivate, soft delete + restore, hard delete only without orders; role changes and deactivation sign the person out everywhere; you can't demote or remove yourself or the last admin; Excel export), Coupons (generate prefix + random code, % or flat, minimum order, dates, usage limits, toggle; unused coupons are deleted, used ones deactivated), Delivery & PIN codes (store rules, per-PIN rules, CSV import that rejects the whole file with line-by-line problems, CSV export, bulk activate/deactivate/delete), Homepage & content (hero slides with ordering and scheduling, replaceable store images with reset to the original, FAQs, policy pages), Blog (TipTap editor loaded only on that screen, categories, drafts, scheduling, featured, SEO; HTML still sanitised on the server), Reviews moderation (hide/show with a note, delete, link to the order), Inbox (contact messages for staff and admins; newsletter list and CSV export for admins), Sales analytics (net revenue, orders, AOV and change vs the previous period, revenue and order charts by day or month in India time, top products, new vs returning customers, COD vs prepaid, RTO rate; CSV, Excel and a server-made PDF report), Orders export to CSV/Excel, Settings (announcement bar, homepage lines) and an append-only audit log of every staff/admin change (who, action, changed fields before → after, IP, request ID) with filters
- [x] M10 Analytics, cookie consent & privacy — cookie banner (Accept all / Essential only / Customize, shown after first paint, reopened from "Cookie settings" in the footer and the account page; asks again after 12 months or when the policy version changes), first-party analytics (`lib/analytics.js`: nothing sent or stored until analytics is allowed — events wait in memory; page views with time on page, sessions, link/button clicks, custom events, UTM and referrer, device/browser/OS from the server, Core Web Vitals via `web-vitals`; beacons as text/plain), ingest at `/api/analytics/collect` + `/consent` (own per-minute limit and silent daily cap per IP, strict validation, query strings dropped, ids stored only as keyed hashes, bots ignored), raw data purged by TTL after `ANALYTICS_RETENTION_DAYS` (90) with daily totals kept in `analyticsdailies`, admin Web analytics & cookies dashboard (page views, visitors, sessions, active now polled every 30 s, average session, pages/session, bounce rate, page-view trend, top pages, traffic sources, devices, Core Web Vitals with good/poor labels, events, consent stats, CSV), DPDP: consent records kept 13 months, fuller privacy policy, account Privacy & data page with "Download my data" (JSON) and "Delete my account" (password + type DELETE; blocked while an order is in progress; orders kept for GST are anonymised, everything else erased, ratings recalculated, confirmation email)
  - Cron (Render): `POST /api/cron/analytics-rollup` nightly (stores the last 3 finished days; the dashboard also fills missing days itself)
  - Existing databases keep the old short privacy policy (the seed never overwrites); edit it under Homepage & FAQ › Pages, or delete the page and re-run `npm run seed`
- [x] M11 SEO, performance & hardening — per-route title/description/canonical (none on noindex pages), Open Graph + Twitter cards with a default share image, JSON-LD for Organization + WebSite search (home), Product, Article, BreadcrumbList and FAQ; `robots.txt`; live `sitemap.xml` built by the API from published products, articles and policies (`/api/seo/sitemap.xml`, cached 1 h, proxied to `/sitemap.xml` by Netlify and the Vite dev server); prerender-ready (`window.prerenderReady` turns true once page data has loaded; crawlers skip the intro animation and cookie banner); responsive images (`lib/images.js`: `srcset`/`sizes` via the optional Netlify Image CDN for bundled images, async decoding, hero/product/article images marked high priority); admin shell split into its own chunk and React/router in a long-cached vendor chunk (shopper entry 41 kB gzip); API response compression; browser crash reporting to the API log (`POST /api/client-errors`, always 204, rate-limited, query strings dropped) from the error boundaries and global handlers; `FE/netlify.toml` with SPA fallback, strict CSP (no inline scripts), HSTS preload, X-Frame-Options, Referrer/Permissions policies, COOP and immutable caching for `/assets`
  - Netlify: set the site base directory to `FE`, set `VITE_API_URL`/`VITE_APP_URL`, change `api.manushyam.com` in `netlify.toml` if the API lives elsewhere, and turn on Prerendering (Site configuration › Build & deploy › Prerendering) so crawlers get rendered HTML
  - Optional: `VITE_IMAGE_CDN=netlify` resizes bundled `/images` through Netlify Image CDN; `BUILD_SOURCEMAP=true` builds hidden source maps
- [ ] Launch blockers for the owner:
  - rotate the admin password from `admin.txt` (committed in 9b8de92 and still in the git history)
  - set `SETTINGS_ENCRYPTION_KEY` on the API (32+ random characters) before saving shipping secrets in the admin panel
  - against the deployed system: ZAP on staging, SSL Labs / Observatory grades, Atlas backups and a restore drill
