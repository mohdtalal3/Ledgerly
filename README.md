# Ledgerly

Ledgerly is a private, mobile-first personal expense tracker for PKR and USD. It combines account balances, income, expenses, transfers, configurable income-tax reserves, reports, and CSV export in a single Next.js application designed for Vercel and Supabase. It works as an installable Progressive Web App with full offline support via Dexie.js (IndexedDB) and Serwist (service worker).

## Features

- PIN login with a signed, HTTP-only, expiring session cookie and basic failed-attempt throttling.
- Dashboard with dual-currency balance, monthly cash flow, account balances, tax totals, category spending, and recent activity.
- Income and expense ledgers with search, month filters, categories/sources, editing-safe calculated balances, and soft deletion.
- PKR/USD original values, automatic 12-hour USD→PKR refreshes, per-transaction rate overrides, and approximate converted values.
- Tax liabilities generated from taxable income at a configurable percentage; partial/full tax payments reduce the selected account only when paid.
- Account-to-account transfers that do not count as income or expenses, with balance checks and optional negative balances.
- Person-based loan tracking with repeated lending, repayments, searchable totals, and outstanding balances. Loans debit/credit the selected account without affecting income or expense analytics.
- Accounts, categories, income sources, general financial rules, theme preference, and security controls in Settings.
- Responsive report table and authenticated CSV export.
- Offline-first PWA: all reads and writes go through local IndexedDB (Dexie.js); a sync manager pushes pending changes to Supabase and pulls remote updates with last-write-wins reconciliation.
- Installable on mobile and desktop with app icons, manifest, and service worker precaching (Serwist).
- Sync indicator in navigation showing online/offline status, pending change count, and one-tap retry.
- Client-side live queries (dexie-react-hooks) replace server-side pagination; pages render instantly from local data.
- Mobile bottom navigation and compact desktop sidebar, dark system theme, touch-friendly controls, empty states, and toast feedback.
- Sticky mobile header with a “More” bottom sheet for Transactions, Transfers, Loans, Tax, Reports, Settings, and Logout.

## Local development

Requirements: Node.js 20+ and a Supabase project.

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open `http://localhost:3000`. Never commit `.env` or `.env.local`.

## Environment variables

| Variable | Purpose | Exposure |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | Browser-safe, although this app uses it server-side |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Reserved for a future Supabase Auth integration | Browser-safe; not used for writes |
| `SUPABASE_SERVICE_ROLE_KEY` | Server database access | Secret; never exposed to Client Components |
| `APP_LOGIN_PIN` | Private unlock PIN | Secret; compared only on the server |
| `SESSION_SECRET` | HS256 session signing key, at least 32 characters | Secret |

Generate the session secret with `openssl rand -base64 48`. The repository's original `.env` was not in `KEY=value` form; replace it with a valid `.env.local` based on `.env.example`.

## Supabase setup

1. Create a Supabase project.
2. Open **SQL Editor → New query**.
3. Paste and run [`supabase/schema.sql`](supabase/schema.sql).
4. Copy the project URL, anon key, and service-role key from Project Settings into `.env.local`.
5. Restart the Next.js development server after changing environment variables.

The schema enables RLS but deliberately creates no browser roles/policies. All access goes through the service-role client in server-only modules. Never place the service key in a variable prefixed with `NEXT_PUBLIC_`.

The migration seeds one future-compatible profile plus Cash, HBL, Payoneer, JazzCash, thirteen expense categories, and five income sources. All financial tables carry `profile_id` so Supabase Auth and multiple users can be added later.

If Ledgerly was installed before the Loans feature was added, run [`supabase/loans-migration.sql`](supabase/loans-migration.sql) once in the SQL Editor. Do not rerun the full schema on an existing database.

If the main schema was already installed before server pagination was added, run [`supabase/pagination-migration.sql`](supabase/pagination-migration.sql) once. Fresh installations only need the current `schema.sql`.

## Authentication

The login Route Handler receives a PIN, hashes both values with SHA-256, and performs a timing-safe comparison against `APP_LOGIN_PIN`. On success it signs a two-week JWT stored in the `ledgerly_session` cookie with `HttpOnly`, `SameSite=Lax`, and `Secure` in production. Middleware performs an early cookie-presence redirect, while the protected layout cryptographically verifies the token.

Five failed attempts from the same forwarded IP trigger a 15-minute best-effort in-memory lock. Because Vercel functions are distributed and ephemeral, connect this counter to Vercel KV or Upstash for strict cross-instance enforcement.

To change the PIN, update `APP_LOGIN_PIN` locally or in Vercel and restart/redeploy. Existing signed sessions remain active until logout/expiry; rotate `SESSION_SECRET` to invalidate all of them.

## Financial model

Money is stored as PostgreSQL `numeric(20,4)` and exchange rates as `numeric(20,6)`. JavaScript calculations use Decimal.js—never binary floating point for persisted conversion or tax values.

The server reads USD→PKR from `https://api.exchangerate.fun/latest?base=USD`. Next.js caches the provider response for 12 hours, and each successful changed value is persisted to `app_settings.usd_to_pkr_rate`. The last stored value is used if the provider is temporarily unavailable. The API is never called from the browser and does not need a key.

Each transaction stores its original amount/currency, applied USD→PKR rate, `amount_pkr`, and `amount_usd`. A PKR transaction divides by the rate for USD; a USD transaction multiplies by it for PKR. The current live rate pre-fills forms, but it can be overridden for the actual settled rate. Historical transactions are never silently repriced. Converted UI values are marked approximate.

Account balance is a database view:

```text
opening balance
+ income + transfer in + opening-balance credits
- expenses - transfer out - tax payments - debit adjustments
```

The current balance is never directly editable. Opening balance is an account property. Soft-deleted transactions leave the calculation automatically.

### Tax

Taxable income creates a liability linked one-to-one to its income transaction. At the default 5%, PKR 100,000 creates PKR 5,000 tax due. Creating that liability does not move account cash. The `record_tax_payment` PostgreSQL function locks the liability, rejects overpayment, inserts the payment transaction, and derives `unpaid`, `partial`, or `paid` status atomically. Only an actual payment debits its selected account.

### Transfers

A transfer has a parent record and linked debit/credit transaction rows. Those rows affect source/destination balances but are excluded from income and expense totals. Source and destination must differ. The server checks calculated source balance unless negative balances are enabled. An optional transfer fee creates a linked expense in the default “Other” category.

### Loans and repayments

Loan activity is grouped by a normalized person name. Entering `Talal` again reuses Talal’s existing record, or the person can be selected explicitly. A lending entry creates a `loan_out` transaction and debits its source account. A repayment creates a `loan_repayment` transaction, credits the receiving cash/bank/wallet account, and reduces that person’s outstanding amount. Neither is counted as income or expense. Repayments above the person’s outstanding PKR-equivalent balance are rejected. Original currency, applied exchange rate, converted values, date, account, and notes remain attached to every entry.

## Verification

```bash
npm test
npm run lint
npm run build
```

The finance unit tests cover exact conversion, configurable tax, signed ledger direction, and decimal summation.

## Offline-first architecture

All dashboard pages are Client Components that read from local IndexedDB via Dexie.js and `useLiveQuery` (dexie-react-hooks). Writes go through `lib/db/operations.ts`, which replicates the financial rules (balance checks, tax liabilities, loan outstanding, transfer fees) locally before marking rows as `pending` for sync.

The sync manager (`lib/sync/sync-manager.ts`) runs automatically on app launch, when the browser regains connectivity, and when the tab becomes visible. It can also be triggered manually via the sync indicator. The flow is push-then-pull:

1. Collect all rows with `sync_status = "pending"` across every table.
2. POST them to `/api/sync`, which upserts/deletes in Supabase using the service-role client.
3. Pull all rows newer than the last sync watermark (full snapshot for deletable tables).
4. Remote rows overwrite local ones unless the local row is still pending (last-write-wins with pending-wins).
5. Mark pushed rows as `synced` and update the watermark.

The service worker (`app/sw.ts`, generated by Serwist) precaches app routes and uses runtime caching for static assets. In development, the service worker is disabled to avoid caching issues.

CSV export remains a server-side Route Handler that queries Supabase directly.

## Vercel deployment

1. Push the project to a Git provider and import it in Vercel.
2. Set all five environment variables for Production and Preview.
3. Confirm `supabase/schema.sql` ran in the matching Supabase project.
4. Keep the default Framework Preset (Next.js), install command (`npm install`), and build command (`npm run build`).
5. Deploy, visit `/login`, and verify a small income/expense/transfer before importing real records.

No persistent filesystem, background server, paid currency API, or custom long-running process is required.

## Current limitations

- Receipt fields store a URL/reference; Supabase Storage upload UI is not included yet.
- Login throttling is process-local until a distributed rate-limit store is connected.
- Settings supports add/archive for categories and sources; drag-and-drop ordering and inline renaming are not yet exposed in the UI (the schema supports both).
- A full multi-tenant switch requires Supabase Auth and profile-scoped RLS policies; the schema is prepared but the app intentionally remains single-user.
- Sync conflict resolution is last-write-wins with pending-wins; no field-level merge or CRDT is implemented.
- The service worker is disabled in development; test PWA features with a production build.

See [`MEMORY.md`](MEMORY.md) for implementation invariants and continuation guidance.

## Personal WhatsApp worker

Run one instance on a trusted always-on computer with Node 22.12+ and persistent storage. Baileys is unofficial and WhatsApp may restrict the linked account. Use a dedicated spare account. Keep the QR, .whatsapp session folder, service role and API key private. Do not run in Vercel functions.

1. Run supabase/whatsapp.sql followed by supabase/whatsapp-actions.sql in the Supabase SQL editor on the existing Ledgerly database. These add the service-role-only transaction and reporting functions.
2. From the repository root run `npm ci` and `npm ci --prefix whatsapp`. The worker uses the same Supabase URL and service role as Ledgerly.
3. Set WHATSAPP_OWNER in .env or .env.local to the comma-separated personal numbers allowed to message the bot (e.g. `12025550101,12025550102`). Both write to the same ledger without sender labels. Exclude the spare number. Set OPEN_ROUTER there and optionally WHATSAPP_DEFAULT_ACCOUNT to an exact active account name (default Cash). OPENROUTER_MODEL defaults to z-ai/glm-5.3-flash.
4. Run `npm run whatsapp` from the root. On the spare phone open WhatsApp → Linked devices → Link a device and scan the terminal QR. Keep the process running. To revoke, unlink from the spare phone. Move the old .whatsapp folder aside before pairing again.
5. From either personal phone send `list` to the spare number. Then send one entry like `500 ka lunch HBL se` or `Received $200 freelancing Payoneer`. Check the reply and sync Ledgerly. Edit or delete mistakes in the app.

Authorized message text (except local help/list commands) and active account, category and source names go to OpenRouter and its selected model provider. Ordinary expense and income entries save immediately. The model can make mistakes. Include the account, numeric amount and currency for clarity. Dates use Karachi time. The database uses the saved exchange rate and tax settings. Income defaults to taxable unless explicitly exempt. Borrowing, transfers with fees, voice notes, pictures and chat edits are unsupported. Only incoming notifications are handled. History is skipped and downtime may miss messages. If a reply is missing, check Ledgerly before resending. A manually resent message has a new ID.

Run `npx tsc -p whatsapp` and `npm test` to check the worker.


### Shared WhatsApp reports and entries

Every authorized number can read the shared ledger. Send `balance`, `HBL balance`, `loans`, `tax`, `summary`, or `recent` for local queries that bypass OpenRouter. Summary defaults to the current month. Recent shows the last eight entries. Balances use active accounts and the saved exchange rate. Reports reflect synced data. Ask in English or Roman Urdu for filters, e.g. “last month food per kitna kharcha hua?” Only the question, catalog names, date and default currency are used for AI parsing. Ledgerly calculates the reply.

Try “Transferred 5000 from HBL to Cash”, “Ali ko 2000 udhar diye Cash se”, “Ali returned 500 to HBL” or “Paid 1000 tax from HBL at 5%”. Valid entries save immediately and the bot replies with the result. Transfers require both accounts. Tax payments are PKR, oldest outstanding liability first within the indicated percentage (defaults to the configured rate). These commands record completed events only. They never initiate external payments.

## iPhone Shortcut

The signed Ledgerly shortcut calls `POST /api/shortcut` directly on the production Vercel site. WhatsApp still runs independently. Both use `whatsapp/handle.ts` and the same Supabase functions. No Mac is required for the iPhone route.

- Configure `OPEN_ROUTER` and a random private `LEDGERLY_SHORTCUT_TOKEN` (at least 32 characters) in the server's environment. Redeploy after changing them. The Shortcut only needs the latter. Anyone with the token can read shared reports and record transactions. Rotate it if exposed. Never share an installed copy containing the token.
- AirDrop the signed file to the phone, import it, and enter the token when asked. Run once online and grant file and network access. Try `help` and `balance` first. Use Siri or keyboard dictation for voice input.
- Enter one message per run. The Shortcut writes to `Ledgerly-Pending.txt` in the Shortcuts folder before sending. Keep this file downloaded if using iCloud Drive. It contains readable, URL-encoded financial text. Use one device per queue and let each run finish before starting another.
- Use `offline 500 lunch` to queue without networking. Enter `sync` or run another entry to process the queue oldest first. A network failure may stop Shortcuts with an iOS error. Retry with `sync`, not by retyping the entry. No background processing is required. Original capture time is used in Karachi time. A processed reply clears that line even if the bot rejected it, so read the results. Enter corrections separately.
- Source is in `shortcuts/Ledgerly.cherri`. To rebuild with Cherri 3 on macOS, run `cherri shortcuts/Ledgerly.cherri --skip-sign`, then `shortcuts sign --mode anyone --input shortcuts/Ledgerly_unsigned.shortcut --output shortcuts/Ledgerly.shortcut`. The template asks for the token on import. Keep signed files outside Git.
