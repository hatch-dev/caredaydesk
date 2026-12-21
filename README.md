# CareDayDesk

Clinic management platform. This repository currently contains the **platform admin panel**: CareDayDesk staff sign in, create clinic workspaces, and each clinic's owner receives a one-time invite to set their own login.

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

| Screen | Route |
| --- | --- |
| S01 Admin sign-in (lockout after 5 failed tries for 30 min) | `/sign-in` |
| S02 Two-step verification, first-time enrolment, backup codes | `/sign-in/verify` |
| S03 Dashboard | `/` |
| S04 Clinics list and drafts in progress | `/clinics` |
| S05 to S11 Create clinic, 7 steps, saved as a draft after each step | `/clinics/new` |
| S12 Created, invite sent | `/clinics/:id/ready` |
| S13 Clinic detail: resend invite, extend trial, change plan, modules, suspend, support access request | `/clinics/:id` |
| Plans, System health, Support access log | `/plans`, `/system-health`, `/support-access` |
| Owner accepts invite: sets password and 2FA (first part of A00) | `/invite/:token` |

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

- The clinic app itself (staff sign-in A00, setup checklist A02, staff and roles A03, audit log A05, booking page P02). The invite page lives in this app for now and should move to the clinic domain.
- A payment gateway for subscriptions. Past-due status and invoices stay manual until one is connected.
- A real SMS provider (`SMS_PROVIDER` only supports `dev-log`).
- Owner approval of support access requests (happens in the clinic app).
