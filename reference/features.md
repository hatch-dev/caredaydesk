# CareDayDesk: feature list

219 features for the first release. The codes match the flow charts. Screen codes in brackets, such as (R01), refer to the wireframes.

## 1. Platform admin panel

### Access and security

- [ ] **PA-01** Admin sign-in with email and password (S01)
- [ ] **PA-02** Required 2-step sign-in with an authenticator app, plus backup codes (S02)
- [ ] **PA-03** Lock after 5 wrong attempts for 15 minutes, and log every sign-in (S01, S02)
- [ ] **PA-04** Session timeout and sign-out (all S screens)

### Dashboard

- [ ] **PA-05** Clinic counts by status: active, invite pending, suspended (S03)
- [ ] **PA-06** “+ Create clinic” in the header on every admin screen (S03 onward)

### Create clinic wizard

- [ ] **PA-07** Step 1: clinic name, primary specialty, other specialties from the 22 main specialties, logo upload (S05)
- [ ] **PA-08** Country first. It drives the phone code, address labels, state dropdown, city dropdown filtered by state (with “add a town not listed”), and postal code check (S05)
- [ ] **PA-09** Step 2: workspace address (subdomain) with an availability check (S06)
- [ ] **PA-10** Currency, time zone, data region, date format and tax type set from the country and shown read-only. Time zone is asked only for multi-zone countries (S06)
- [ ] **PA-11** Optional tax number, with the label following the country (S06)
- [ ] **PA-12** Step 3: owner name, email and mobile, and “also a practitioner”, which gives them practitioner rights too (S09)
- [ ] **PA-13** Step 4: starter setup, loading sample services and default message templates (S10)
- [ ] **PA-14** Step 5: review every step, with Edit links back to each (S11)
- [ ] **PA-15** Save the wizard as a draft and continue it later (S04)
- [ ] **PA-16** Every new clinic is on the Free plan, and modules follow the chosen specialties (S11)
- [ ] **PA-17** Create: provision the workspace and send the owner invite by email and SMS, with a 7-day single-use link (S12)

### Manage clinics

- [ ] **PA-18** Clinics list with search and status filter (S04)
- [ ] **PA-19** Clinic detail: profile, owner, usage (S13)
- [ ] **PA-20** Edit platform limits per clinic, such as staff seats (S13)
- [ ] **PA-21** Resend or copy the owner invite (S13)
- [ ] **PA-22** Suspend and reactivate a clinic. Suspending signs all staff out and shows a contact message on its sign-in and booking pages (S13)
- [ ] **PA-23** Support access to a clinic, only with the clinic’s permission, and logged (S13)

## 2. Clinic panel: sign-in and clinic setup

### Sign-in (A00)

- [ ] **CS-01** One sign-in for all staff roles, with email and password (A00)
- [ ] **CS-02** 2-step sign-in: required for owner and manager, optional for others. First sign-in shows a QR code and backup codes (A00)
- [ ] **CS-03** Forgot password, with a reset link by email (A00)
- [ ] **CS-04** Lockout after 5 failed attempts, 30-minute idle timeout, and “keep me signed in” on trusted devices (A00)
- [ ] **CS-05** After sign-in, the menu shows only what the person’s role allows (all clinic screens)
- [ ] **CS-06** A suspended workspace shows a contact message instead of signing in (A00)

### Setup overview

- [ ] **CS-07** Setup checklist with progress and a Finish link on each open item (A02)
- [ ] **CS-08** Booking page link with Copy and Preview, shown once the minimum setup is done (A02)

### Clinic profile and hours

- [ ] **CS-09** Edit clinic name, logo, address and contact details, and turn clinical records on or off (A02.1)
- [ ] **CS-10** Opening hours per day, including split hours and closed days (A02.2)
- [ ] **CS-11** Holidays and part-day closures. Bookings on a new holiday are listed so they can be moved (A02.2)

### Rooms and equipment

- [ ] **CS-12** One list of rooms, shared areas and equipment, with type and status (A02.3)
- [ ] **CS-13** Add with suggestion chips for the clinic’s specialties (A02.3)
- [ ] **CS-14** Mark out of service with an until-date. Affected bookings are listed (A02.3)
- [ ] **CS-15** Capacity setting for shared areas only, such as a physio gym (A02.3)

### Services and prices

- [ ] **CS-16** Services grouped by specialty, showing length and price (A02.4)
- [ ] **CS-17** Add or edit a service: name, length, price, and “Patients can book online” (A02.5)
- [ ] **CS-18** More options: which practitioners, which rooms (any free one is used), buffer and tax rate (A02.5)
- [ ] **CS-19** Stop offering a service without deleting its history (A02.5)

### Booking rules

- [ ] **CS-20** Minimum notice and how far ahead patients can book (A02.6)
- [ ] **CS-21** Slot hold time at checkout, default 10 minutes (A02.6)
- [ ] **CS-22** One clinic-wide deposit rule: none, a fixed amount, or a percentage of the price (A02.6)
- [ ] **CS-23** Free cancel cutoff, late cancel and no-show rule (keep deposit, refund it, or charge full price), and reschedule limit (A02.6)
- [ ] **CS-24** Waiting list on or off, with the time allowed to accept an offer (A02.6)
- [ ] **CS-25** Policy text shown to patients, built from these rules (A02.6)

### Tax, invoices, payments and forms

- [ ] **CS-26** Tax number, “prices include tax” switch, and tax rates (A02.7)
- [ ] **CS-27** Invoice and receipt number format and next number, plus a footer note (A02.7)
- [ ] **CS-28** Connect the online payment gateway (A02.8)
- [ ] **CS-29** Turn on offline methods: cash, card (POS), UPI, bank transfer (A02.8)
- [ ] **CS-30** Intake and consent forms for each of the 22 specialties, with light edits and when each is asked for. Fully custom forms are Phase 2 (A02.9)
- [ ] **CS-31** Form versions. Signed consents keep the version they were signed on (A02.9)
- [ ] **CS-32** Urgent appointments: turn online urgent requests on or off, pick the urgent service, set call-back time, minimum notice and deposit (default none), with the emergency number shown by country (A02.6)
- [ ] **CS-33** Keep urgent slots free for each practitioner each day; unused ones open to normal booking a set time before. Any service can be marked for urgent use (A02.6, A02.5)
- [ ] **CS-34** Add or remove specialties after the clinic is created. Adding one loads its forms, starter services and consents (A02.1)

## 3. Clinic panel: staff and roles

- [ ] **ST-01** Staff list with name, role, 2-step status, last sign-in and status (Active, Invited, Invite expired, Deactivated) (A03)
- [ ] **ST-02** Search, and filter by role and status (A03)
- [ ] **ST-03** Invite step 1: name, email, mobile and role. Duplicate email check (A03.1)
- [ ] **ST-04** Invite step 2 for practitioners: one or more specialties, services from those specialties only, registration number, “Show on booking page” (A03.2)
- [ ] **ST-05** Send the invite by email and SMS. Single-use link, valid 7 days. Copy, resend (new link) and cancel (A03.3)
- [ ] **ST-06** Accept the invite: verify mobile, set a password of 12+ characters or use an existing login, set up 2-step (A03.4)
- [ ] **ST-07** Staff detail: profile, role, security, password reset, link to their audit entries (A03.5)
- [ ] **ST-08** Practitioner working hours: weekly sessions per day, with breaks shown as gaps (A03.5a)
- [ ] **ST-09** Leave and date changes, such as custom hours on one date (A03.5a)
- [ ] **ST-10** Slot preview for a chosen service, using the same engine as booking (A03.5a)
- [ ] **ST-11** Saving hours lists affected bookings to move or keep, and never cancels them on its own (A03.5a)
- [ ] **ST-12** A practitioner can edit their own hours and leave (A03.5a)
- [ ] **ST-13** Change role with a reason. Manager changes need the owner’s code. Upcoming appointments are handled when someone stops being a practitioner (A03.6)
- [ ] **ST-14** Deactivate: move or cancel every upcoming appointment first, notify patients, sign the person out at once, remove them from the booking page (A03.7)
- [ ] **ST-15** Reactivate a deactivated person with the same role and hours (A03)
- [ ] **ST-16** Read-only “What each role can do” for the 5 fixed roles. An owner or manager with a practitioner profile also has practitioner rights (A03.8)
- [ ] **ST-17** Transfer ownership to an active manager, with the owner’s 2-step code (A03.11)
- [ ] **ST-18** Role permissions enforced on the server for every action, not only by hiding buttons (all)
- [ ] **ST-19** Discount limits by role (practitioner 10%, reception 5%), with a manager’s code for more (V05)

## 4. Clinic panel: front desk

### Today and queue

- [ ] **FD-01** Today screen with counts by status: Scheduled, Arrived, In treatment, Completed, No-show, Cancelled (R01)
- [ ] **FD-02** Live queue for all practitioners, with filters by practitioner and status (R01)
- [ ] **FD-03** Each row shows time, patient, medical alerts, amount due, deposit paid, service, practitioner, room and waiting time (R01)
- [ ] **FD-04** Row actions that follow the status: Check in, Send in, Open visit, Invoice, Mark no-show. Booking-only clinics see Mark completed in place of Send in (R01)
- [ ] **FD-05** Waiting-list offers and new online bookings shown at the top (R01)

### Calendar

- [ ] **FD-06** Day and week views, by practitioner or by room and equipment (R02)
- [ ] **FD-07** Leave, breaks, holidays and checkout holds shown as blocked. Colour by status (R02)
- [ ] **FD-08** Drag to reschedule, with the same checks as booking. Inside the cutoff it needs permission and is logged (R02)
- [ ] **FD-09** Offer a freed slot to the waiting list (R02)

### Booking at the desk

- [ ] **FD-10** Book appointment side panel, opened from Today, Calendar or a patient record (R03)
- [ ] **FD-11** Find a patient by name, mobile or ID, or register a new one inline (R03)
- [ ] **FD-12** Pick service, practitioner (or any available) and time, with the room picked automatically (R03)
- [ ] **FD-13** Conflict check that blocks Confirm when a practitioner or room is taken (R03)
- [ ] **FD-14** Repeat as a follow-up series: every N weeks for N visits (R03)
- [ ] **FD-15** Walk-in: book for now and mark Arrived in one step (R01, R03)
- [ ] **FD-16** Reschedule and cancel with a reason. The policy decides any refund, which goes to B03. After check-in, a patient who leaves is cancelled as “Left without being seen”, and a check-in can be undone (R01, R03)
- [ ] **FD-17** Send a payment link for a deposit on a desk booking (R03)

### Patients

- [ ] **FD-18** Register a patient: identity, contact, preferences, emergency contact, optional government ID (R04)
- [ ] **FD-19** Duplicate warning on the same mobile and date of birth, with Open existing, Add as family, or Continue (R04)
- [ ] **FD-20** Family and guardian links. A minor needs a guardian (R04)
- [ ] **FD-21** Medical alerts that show on the queue, calendar and visit (R04)
- [ ] **FD-22** Auto-assigned patient ID (R04)
- [ ] **FD-23** Send a self-registration link (R04)
- [ ] **FD-24** Patient search from the top bar on every clinic screen (all)
- [ ] **FD-25** Patient record with tabs: Overview, Visits and notes, Treatment plans, Documents and consent, Billing, Messages, Family, Activity log. Tabs follow the role (R05)
- [ ] **FD-26** Upload documents, and share selected documents with the patient (R05)
- [ ] **FD-27** Mark no-show after a grace time. The clinic’s no-show rule is applied (R01)
- [ ] **FD-28** Urgent requests queue with a count on Today: problem, pain level, red flags, time waiting, call-back due (R01, R06)
- [ ] **FD-29** Handle a request: call back, book a kept-free urgent slot, squeeze in, or send to an emergency department with a reason (R06)
- [ ] **FD-30** Emergency squeeze-in and emergency walk-in: shows which patients will be delayed and by how long, and sends them a running-late message (R06)
- [ ] **FD-31** Squeeze-in needs the urgent booking permission and is logged; urgent appointments carry an Urgent tag in the calendar and queue (R06, R02)

## 5. Clinic panel: practitioner and clinical

- [ ] **CL-01** “My visits” list for the signed-in practitioner, showing today’s patients and their status (Nav)
- [ ] **CL-02** Visit tracker showing all 8 steps, with the patient’s alerts on every visit screen (V01 to V08)
- [ ] **CL-03** Check-in: confirm identity and contact, check the intake form and consents, complete missing ones on a tablet, confirm the room (V01)
- [ ] **CL-04** Charting: complaint and history, medical history from the record, vitals (V02)
- [ ] **CL-05** An assessment form for each of the 22 specialties, opened from the booked service. The general form is used until a clinician has checked a specialty’s own form (V02, V02.1)
- [ ] **CL-06** Diagnosis, clinical notes and prescription, with a draft auto-save (V02)
- [ ] **CL-07** Sign the note to lock it. Changes after signing are added as an addendum (V02)
- [ ] **CL-08** Attachments on the visit, such as an X-ray or report (V02, R05)
- [ ] **CL-09** Treatment plan with stages, procedures from the catalogue, tooth or area, practitioner, estimate and target date (V03)
- [ ] **CL-10** Plan status: Draft, Proposed, Accepted, In progress, Completed, or Declined. Accepted in the clinic or by the patient in the portal (V03, P09)
- [ ] **CL-11** Print or send an estimate (V03)
- [ ] **CL-12** Procedures completed: tick done items from the plan, add unplanned ones, with who did it, notes and materials (V04)
- [ ] **CL-13** Only ticked procedures go to the invoice (V04, V05)
- [ ] **CL-14** Nurse or assistant can record vitals, intake and procedures they performed (V01, V02, V04)
- [ ] **CL-15** Opening a note for a patient you are not treating is allowed but logged (A05)
- [ ] **CL-16** Share a prescription or document with the patient’s portal (R05, P09)
- [ ] **CL-17** Chart key measurements across visits, such as blood pressure, HbA1c or a child’s growth, as set for each specialty (R05, V02.1)
- [ ] **CL-18** Test-only visits for labs and scans go from check-in straight to procedures, where the report is attached and shared (V00, V04)

## 6. Clinic panel: billing and payments

### Invoices

- [ ] **BL-01** Draft invoice built automatically from completed procedures (V05)
- [ ] **BL-02** Add items such as products, edit quantity, and remove items while it is still a draft (V05)
- [ ] **BL-03** Discounts per line, limited by role, with a manager’s code above the limit (V05)
- [ ] **BL-04** Tax per line from the service’s tax rate, with prices including or excluding tax as the clinic set it (V05)
- [ ] **BL-05** Deposit and advance balance deducted automatically (V05)
- [ ] **BL-06** Issue the invoice with the next invoice number. Issued invoices cannot be edited (V05)
- [ ] **BL-07** New invoice outside a visit, from the patient record (R05)

### Payments

- [ ] **BL-08** Pay in full or part-pay (V06)
- [ ] **BL-09** Split across methods: cash, UPI, card (POS), bank transfer (V06)
- [ ] **BL-10** Required reference for offline methods where one exists, such as a UTR or POS approval code (V06)
- [ ] **BL-11** Send an online payment link. It is marked paid only on a verified gateway event (V06)
- [ ] **BL-12** Each payment records method, reference, time and who collected it (V06)
- [ ] **BL-13** Unpaid balance stays on the patient’s account and shows on R01 and R05 (V06)
- [ ] **BL-14** Receipt listing every payment and the balance due. Print, WhatsApp or email (V07)

### Refunds and credit notes

- [ ] **BL-15** Request a refund or a credit note against an invoice, with amount, reason and method (B03)
- [ ] **BL-16** Approval queue. A manager approves with their 2-step code, or rejects with a reason (B03)
- [ ] **BL-17** Gateway refunds sent automatically on approval. Offline refunds need a reference when paid out (B03)
- [ ] **BL-18** Credit note to cancel or correct an issued invoice. Nothing is deleted, and every step is a new ledger entry (B03)

### Daily collections

- [ ] **BL-19** Totals by method for the day, with a filter by staff member (B04)
- [ ] **BL-20** Cash drawer count, showing any short or over amount (B04)
- [ ] **BL-21** Match UPI, bank and card payments and mark them reconciled. Mismatches are flagged (B04)
- [ ] **BL-22** Pending online payments excluded from totals (B04)
- [ ] **BL-23** Export CSV or PDF, and close the day, which locks that day’s payments (B04)
- [ ] **BL-24** Invoice status and payment status kept separately: Draft, Issued or Cancelled, and Unpaid, Partially paid, Paid or Refunded (system)

## 7. Clinic panel: messages, reports, audit and security

### Messages (A04)

- [ ] **AD-01** Connect email, SMS and WhatsApp providers, and show each one’s status, including WhatsApp templates pending approval (A04)
- [ ] **AD-02** Automatic messages, each with on or off, timing and channels: confirmation, reminders (24 hours and 2 hours before), rescheduled or cancelled, intake form request, payment link and receipt, follow-up due, waiting-list offer (A04)
- [ ] **AD-03** Template editor with placeholders and a preview per channel (A04)
- [ ] **AD-04** Channel follows each patient’s preference, with fallback to the next allowed channel if one fails (system)
- [ ] **AD-05** Delivery log per message, also shown on the patient’s Messages tab (A04, R05)

### Reports (A01)

- [ ] **AD-06** Owner and manager home with key figures: appointments, share booked online, no-show rate, collected, receivables, refunds (A01)
- [ ] **AD-07** Filters: date range, practitioner, service, booking source (online, desk, walk-in) (A01)
- [ ] **AD-08** Report tabs: Appointments, No-shows, Daily collections, Receivables, Practitioner revenue, Service mix (A01)
- [ ] **AD-09** Money figures count only confirmed payments (A01)
- [ ] **AD-10** Export each report to CSV and PDF (A01)
- [ ] **AD-11** Practitioners see only their own figures (A01)

### Audit and data (A05)

- [ ] **AD-12** Audit trail filtered by user, area and date, showing who, when, what, old and new values, and the reason (A05)
- [ ] **AD-13** Logged events: sign-ins and lockouts, clinical records viewed or changed, discounts, refunds, reschedules inside the cutoff, role and permission changes, settings changes, rejected gateway events (A05)
- [ ] **AD-14** Audit log cannot be edited or deleted, and can be exported (A05)
- [ ] **AD-15** Security settings: session timeout and 2-step rules (A05)
- [ ] **AD-16** Backup status and data retention periods (A05)
- [ ] **AD-17** Handle patient data requests from the portal: data download and account closure (A05, P10)

## 8. Patient portal

### Booking

- [ ] **PP-01** Find a clinic by area, specialty or name, with “use my location” (P01)
- [ ] **PP-02** Clinic’s own booking link that opens straight at the service step (P02)
- [ ] **PP-03** Choose a service grouped by specialty, showing length and price. Clinics with more than three specialties ask for the specialty first. Only online-bookable services appear (P02, P02a)
- [ ] **PP-04** Choose a practitioner or “Any available” (P03)
- [ ] **PP-05** Available slots by day, in clinic time, with full days and holidays marked (P04)
- [ ] **PP-06** Hold the slot on Continue, with a countdown on the next steps (P04 to P06)
- [ ] **PP-07** Join the waiting list when no time works (P04)
- [ ] **PP-08** Summary bar on every step, with Change links that reset only the later choices (P02 to P06)
- [ ] **PP-09** Sign in with a one-time code to the mobile, with no password (P05)
- [ ] **PP-10** Book for self, a family member, or a new person (P05)
- [ ] **PP-11** New patient details and consent at first booking (P05)
- [ ] **PP-12** Deposit through the hosted payment checkout, only when the clinic’s rule is on. Policy shown before paying (P06)
- [ ] **PP-13** Payment failed screen: retry, or pick another time (P06a)
- [ ] **PP-14** Hold expired screen: back to slots with choices kept (P06b)
- [ ] **PP-15** Confirmation with details, add to calendar, and the manage link (P07)
- [ ] **PP-16** Intake form to fill after booking, when the service has one (P07)

### After booking

- [ ] **PP-17** My bookings: upcoming and past (P08)
- [ ] **PP-18** Reschedule inside the clinic’s rules. The old slot is freed only once the new one is confirmed (P08)
- [ ] **PP-19** Cancel with the policy shown first: free or late, and what happens to the deposit (P08)
- [ ] **PP-20** Book again with the same clinic (P08)
- [ ] **PP-21** Accept or decline a waiting-list offer (P08)
- [ ] **PP-22** Bills: amount due and pay online (P09)
- [ ] **PP-23** Receipts as PDF (P09)
- [ ] **PP-24** Treatment plan: view, accept or decline (P09)
- [ ] **PP-25** Documents the clinic shared, such as prescriptions and reports (P09)
- [ ] **PP-26** Profile: personal details and contact preferences (P10)
- [ ] **PP-27** Family members and dependents (P10)
- [ ] **PP-28** Privacy: view consents, download data, ask to close the account (P10)
- [ ] **PP-29** Patients see only their own records and those of approved dependents (system)
- [ ] **PP-30** Works well on phones, as a responsive web portal (all P screens)
- [ ] **PP-31** “Need to be seen today?” entry on the service step, shown only when the clinic turned urgent requests on (P02)
- [ ] **PP-32** Urgent request: problem, description, pain level and red-flag checks; a red flag shows the call-112 emergency message first. Every urgent screen shows the safety line (PU1)
- [ ] **PP-33** Hold a kept-free urgent slot today and finish booking, or ask the clinic to call back and see the request status (PU1, PU2)

## 9. Shared system features (behind every panel)

### Slot engine and bookings

- [ ] **SY-01** One slot engine used by the portal, the desk and the hours preview (P04, R03, A03.5a)
- [ ] **SY-02** Slots respect practitioner hours, clinic hours and holidays, leave, service length and buffer, room availability, existing bookings and holds, minimum notice and how far ahead (all)
- [ ] **SY-03** Concurrency check so two confirmed bookings can never share a practitioner or room slot (all)
- [ ] **SY-04** Holds expire on time and release the slot (P06b)
- [ ] **SY-05** Appointment statuses applied in the same way everywhere: Held, Scheduled, Arrived, In treatment, Completed, No-show, Cancelled (all)

### Payments and ledger

- [ ] **SY-06** Payment gateway integration with signed webhooks. Unsigned or failed events are rejected and logged (P06, V06, P09)
- [ ] **SY-07** A late gateway success on a released slot is refunded automatically, and the patient is told (P06)
- [ ] **SY-08** A manually recorded offline payment is never treated as gateway-confirmed (V06, B04)
- [ ] **SY-09** Ledger that never changes past entries: corrections are new entries (B03, B04)

### Notifications

- [ ] **SY-10** Message sending queue with retries, channel fallback and delivery status (A04)
- [ ] **SY-11** One-time codes by SMS for patient sign-in and staff mobile checks (P05, A03.4)

### Security and tenancy

- [ ] **SY-12** Multi-tenant isolation: every record belongs to one clinic, and every query is limited to it (all)
- [ ] **SY-13** Role-based access checked on the server (all)
- [ ] **SY-14** Passwords hashed, 2-step sign-in, lockouts, session timeouts (A00, S01)
- [ ] **SY-15** Data encrypted in transit and at rest, with daily backups and a tested restore (A05)
- [ ] **SY-16** Audit events written for every sensitive action (A05)

### Region and quality

- [ ] **SY-17** Country-driven settings: phone format, address format, currency, time zone, date format, tax type (S05, S06)
- [ ] **SY-18** Responsive web for every panel: desk and practitioner screens on tablets, portal on phones (all)
- [ ] **SY-19** Accessibility basics: keyboard use, visible focus, readable contrast, labels on every field (all)
- [ ] **SY-20** Availability, performance and recovery targets, to be agreed in the contract (scope section 9)
