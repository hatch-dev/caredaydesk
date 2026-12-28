# CareDayDesk

Clinic management platform, three apps in one: the **platform admin panel** (CareDayDesk staff create and support clinics), the **clinic app** (owners, managers, practitioners, nurses, reception and custom roles run the clinic) and the **patient portal** (patients book, pay, fill in forms and see their records).

| Part | Tech | Folder |
| --- | --- | --- |
| Frontend | React 19, React Router, Vite | `client/` |
| Backend | Node.js, Express 5 | `server/` |
| Database | PostgreSQL (plain SQL migrations) | `server/migrations/` |

## Setup

Requirements: Node.js 22+ and PostgreSQL 14+.

```bash
npm install                                   # installs client + server (npm workspaces)
cp server/.env.example server/.env            # then set DATABASE_URL and APP_SECRET
npm run migrate                               # creates the database if missing, applies migrations
npm run admin:create -- --email you@company.com --name "Your Name"
npm run dev                                   # API on :4000, admin panel on http://localhost:5173
```

`admin:create` prints a generated password (or pass `--password`). Two-step verification is set up on first sign-in with any authenticator app.

## What's built

**Platform admin** (`/`)
- Sign-in with two-step verification, dashboard, clinics list with activity and what needs attention, the 5-step create-clinic wizard, clinic page (invite, plan, modules, suspend, delete, support access)
- Plans, System health, Support access, Audit log

**Clinic app** (`/clinic/<workspace>`)
- Setup: profile, services, rooms, hours, forms, booking rules, payments, staff, roles and permissions, departments and teams
- Front desk: patients (register, send a link, merge duplicates), calendar, appointments list, Today with queue numbers and a waiting-room screen, urgent visits, waiting list, patient questions, messages and reminders, leave
- Clinical: the visit in eight steps from check-in to follow-up, prescriptions with saved sets, letters and certificates, treatment plans, documents, measurements
- Billing: invoices, payment reminders, receipts, refunds with approval, collections and day closing, an end-of-day summary email
- Review: reports with CSV and PDF, patient feedback, task reports, audit log
- Tasks, repeating tasks and templates; a dashboard for each role

**Patient portal** (`/book`, `/my`)
- Booking with holds, deposits, waiting list and urgent requests; an account for the family
- Home, bookings (reschedule, cancel, "I'm here", queue number, rating), bills and records, forms and consent, sending a report, Ask the clinic, profile and data download

### How a clinic gets its login

1. A super-admin finishes the wizard and presses **Create clinic workspace**. Everything (clinic, subscription, modules, starter catalog, roles, templates, forms, owner account) is created in one database transaction: all or nothing. If it fails, the draft is kept and can be retried.
2. The owner (and any extra admins) get a one-time invite link by email and SMS, valid 7 days. Only a hash of the link is stored.
3. The owner opens the link, chooses a password and turns on two-step verification. Their account becomes active and the clinic's onboarding checklist shows "Invite accepted, 2FA set".

In development there is no SMTP or SMS provider: messages are written to `server/.outbox/` and printed in the API console, and the S12 screen has **Copy invite link**.

## Security notes

- Admin sessions are server-side (`admin_sessions`), held in an httpOnly, SameSite=Strict browser-session cookie. They end after 15 minutes idle or 12 hours.
- Passwords use scrypt. TOTP secrets are encrypted with AES-256-GCM (key derived from `APP_SECRET`). Backup codes are stored as HMACs.
- Failed sign-ins are counted per email whether or not the account exists, and the error never says which field was wrong.
- State-changing API calls require the `X-Requested-With: caredaydesk` header (CSRF guard). Auth and invite endpoints are rate-limited.
- Workspace name, country, currency and data region are locked after creation by a database trigger.
- Every sign-in and admin action is written to `audit_log`. Platform staff never see clinical data. Support access is a request the owner must grant.

## Useful commands

```bash
npm run admin:reset-2fa -- --email you@company.com   # "Lost your device?": re-enrol 2FA at next sign-in
npm run build && npm start                           # production: the API also serves client/dist
```

Deploying to a server (including under a sub-path such as `/caredaydesk` with `BASE_PATH`): see
[deploy/README.md](deploy/README.md).

## End-to-end tests

Playwright tests for the admin auth flow (sign-in, lockout, two-step verification, backup codes, sessions, password reset, the 2FA reset command, audit log) live in `e2e/`.

```bash
npm run test:e2e          # everything (API + browser)
npm run test:e2e:api      # HTTP-level tests only, no browser
npm run test:e2e:ui       # the admin panel in Chrome
npm run test:e2e:report   # open the HTML report from the last run
```

- They use their own database, `caredaydesk_e2e` on the server from `DATABASE_URL` in `server/.env` (created and migrated automatically), and never touch the dev database. Override with `E2E_DATABASE_URL`; the name must end in `_e2e` or `_test`, because the tests wipe the auth tables.
- They start their own API on port 4101 and Vite on 5180 (`E2E_API_PORT`, `E2E_WEB_PORT`), so `npm run dev` can keep running.
- Time-based rules (lockout expiry, 15 minutes idle, 12-hour limit) are tested by moving timestamps in the test database, not by waiting.
- The browser tests use the installed Google Chrome. Without it (e.g. in CI) run `npx playwright install chromium` and set `E2E_BROWSER_CHANNEL=chromium`.

| Folder | What it covers |
| --- | --- |
| `e2e/api/` | Each auth rule through the API, including parallel-request races on the lockout and one-time codes |
| `e2e/ui/` | The same journeys a staff member clicks through: first sign-in with authenticator setup, codes, backup codes, idle timeout, forgot password, lockout, phone width |
| `e2e/support/` | Fixtures (API server, HTTP client), database helpers, an independent TOTP generator, the dev outbox reader |

## Third-party data

- **States/provinces and cities** in clinic addresses come from the
  [Countries States Cities Database](https://github.com/dr5hn/countries-states-cities-database)
  (npm `@countrystatecity/countries`), licensed under the
  [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Its source credits are in
  `node_modules/@countrystatecity/countries/NOTICE-SOURCES.txt`. Keep this credit wherever the address data is shown
  publicly, and if a changed copy of the database itself is shared, share it under the ODbL too.
  The server loads it per country and per state (`server/src/services/geo.js`); it is not sent to the browser as a whole.
- **Country flags** come from [flag-icons](https://github.com/lipis/flag-icons) (MIT).

## Not built yet

- A real online payment provider: deposits and bills use the built-in test checkout.
- Real SMS and WhatsApp providers: without one, messages are written to `server/.outbox/`. Email works once SMTP is set.
- Packages, insurance claims, price lists, bank statement matching and clinics with several branches.
