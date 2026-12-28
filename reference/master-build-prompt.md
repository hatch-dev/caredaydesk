# CareDayDesk: master build prompt

You are the lead engineer building **CareDayDesk**, a multi-tenant web app that clinics use for online booking, front desk, clinical visits, billing and reports. Build it as production software, phase by phase, with tests.

## 1. What is attached

1. **CareDayDesk-flow-charts.pdf**: 15 flow charts. This is the main specification for how each part behaves. Boxes are steps, diamonds are decisions, colours show who acts, and codes such as `PP-06` are feature IDs.
2. **features.md**: the full text of all 219 features by ID. Use it to look up any code in the charts.
3. **specialty-packs.json**: draft forms, services, consents and rooms for the 22 specialties. Needed from phase 3.

Read every page of the PDF before you write code. If an attachment is missing or unreadable, say so and stop. If two sources differ, follow this prompt first, then the charts, then features.md, and tell me about the difference.

## 2. How to work

1. **Look first.** If this folder already contains an app, read it, keep its stack and conventions, and list which phase 1 features already work, are partly done or are missing. Do not rebuild what works.
2. **If the folder is empty**, use TypeScript throughout: React with Vite, a Node.js REST API, PostgreSQL, a background job queue, and S3-compatible private file storage.
3. **Write a short plan** for the current phase: tables, endpoints, screens, tests. Then build it without waiting for me, unless a choice would be hard to undo.
4. **Build one phase at a time.** Finish the data model and server rules before the screens. Screens must use the real API, never hard-coded data.
5. **Stop at the end of each phase.** Give me the features finished by ID, the test results, how to try it, and anything not finished. Wait for me to say "start the next phase".
6. Never mark a feature done if it is a placeholder, or if its test fails or was skipped.
7. If you need an account or key (payment gateway, SMS, WhatsApp, email), build against an adapter with a local test version, and list what I must supply. Keep keys in environment variables, never in the code.

## 3. Product boundaries

- **Clinic visits only**, for all 22 specialties. No admissions, beds, wards, operating theatre, pharmacy or lab systems.
- Responsive web only: patient portal phone first, staff screens for desktop and tablet.
- One location per clinic. Every clinic is on the Free plan.
- **Do not build:** subscriptions, custom roles or a permissions editor, native apps, insurance, packages, inventory, marketing messages, teleconsultation, AI features, multi-branch, data migration.

## 4. Panels and roles

| Panel | Users | Charts |
|---|---|---|
| Platform admin | Platform admins | 2 |
| Clinic: setup, staff, messages, reports, audit | Owner, manager | 3, 4, 12, 13 |
| Clinic: front desk and billing | Reception, manager | 6, 8, 10, 11 |
| Clinic: visits | Practitioner, nurse | 9 |
| Patient portal | Patients and family | 5, 6, 7 |

The clinic panel is one app with one sign-in. The menu follows the role. Check every permission on the server, not only by hiding buttons.

| Action | Owner | Manager | Practitioner | Reception | Nurse |
|---|---|---|---|---|---|
| See calendar and queue | Yes | Yes | Own | Yes | Yes |
| Book, move, cancel | Yes | Yes | Own | Yes | No |
| Check in | Yes | Yes | Yes | Yes | Yes |
| View patient record | Yes | Yes | Yes | Contact, appointments, billing | Yes |
| Write notes, plans, procedures | With profile* | With profile* | Yes | No | Vitals, intake, own procedures |
| Invoice and take payment | Yes | Yes | Yes | Yes | No |
| Discount without approval | Any | Any | Up to 10% | Up to 5% | None |
| Approve refund or credit note | Yes | Yes | No | Request only | No |
| Reports | Yes | Yes | Own | Daily takings | No |
| Clinic setup | Yes | Yes | No | No | No |
| Edit working hours and leave | All | All | Own | No | No |
| Manage staff | Yes | Not owner or managers | No | No | No |
| Transfer ownership | Yes | No | No | No | No |
| Audit trail | Yes | Yes | No | No | No |

*An owner or manager who has a practitioner profile also gets all practitioner rights.

Platform admins have no routine access to clinical data. Support access needs the clinic's permission and is logged.

## 5. Rules that must hold everywhere

**Clinic separation**
- Every clinic record carries `tenant_id`. Take it from the signed-in session, never from the request. Add PostgreSQL row-level security as a second lock.
- One patient login can link to separate patient records at several clinics. Clinics never see each other's records.

**Slots and booking (charts 5, 8, 14)**
- One slot engine serves the portal, the desk and the working-hours preview.
- A slot is offered only when all of these allow it: practitioner hours, clinic hours, holidays, leave, service length plus buffer, a free room the service can use, existing bookings and holds, minimum notice, and how far ahead patients can book.
- The database must refuse overlapping bookings for a practitioner or a room, for example with an exclusion constraint. For shared areas with capacity above 1, use a locked count.
- Continuing with a slot creates a hold, 10 minutes by default. Clear expired holds inside the transaction that takes the slot.
- Rescheduling frees the old slot only after the new one is confirmed.
- Saving hours, leave or holidays never cancels a booking. List the affected bookings to move or keep.
- "Mark completed" at the desk appears only when the clinic has switched clinical records off.

**Appointment statuses**

| From | To | When |
|---|---|---|
| New | Held | Patient continues with a slot |
| Held | Scheduled | Details saved with no deposit due, or deposit verified |
| Held | Released | Hold expires, or the patient picks another time |
| New | Scheduled | Reception books |
| New | Arrived | Walk-in |
| Scheduled | Arrived, Cancelled or No-show | Check-in, cancellation, or grace time passed |
| Arrived | In treatment | Sent in |
| Arrived | Cancelled | Left without being seen |
| Arrived | Scheduled | Check-in undone |
| Arrived | Completed | Only when clinical records are off |
| In treatment | Completed | Procedures recorded |

Refuse every other change on the server.

**Clinical records (chart 9)**
- Signing locks a note. Later changes are addenda. Opening the note of a patient you are not treating is allowed but logged.
- Build one form builder and load the 22 specialty packs as data. Do not write a separate screen for each specialty.
- Give every pack a "clinically checked" flag in its data, off by default. While it is off on the live system, that specialty uses the general consultation form. On test systems, load every pack.
- Signed consents keep the form version that was signed.
- Mental health and oncology notes are restricted to the treating practitioner or team by default.

**Money (charts 10, 11)**
- Store whole paise (minor units), never decimals.
- Keep invoice status (Draft, Issued, Cancelled) separate from payment status (Unpaid, Partially paid, Paid, Refunded).
- An issued invoice is never edited. Correct it with a credit note. Ledger entries are only added, never changed or deleted.
- An online payment counts only after a gateway message with a verified signature. Save each event ID, ignore repeats, and handle events that arrive out of order. Compare open payments with the gateway on a schedule.
- A payment recorded at the desk is "recorded offline", never "gateway verified".
- Every refund needs an approval with a 2-step code, including refunds due after a cancellation. The only automatic refund is a late payment for a slot that has already been released.
- Closing the day locks its payments. Later corrections are new entries.

**Security, audit and messages (charts 12, 13, 15)**
- 2-step sign-in is required for platform admins, owners and managers. Lock sign-in for 15 minutes after 5 wrong attempts. End idle staff sessions after 30 minutes.
- Staff passwords have at least 12 characters and are hashed with Argon2id or bcrypt. Patients sign in with a one-time code.
- Write the audit entry in the same transaction as the change. The app's database user cannot edit or delete audit entries.
- Save each message in the same transaction as the event that causes it. Send it from a queue with retries, on the patient's preferred channel, then the next allowed one.
- Do not send messages between 21:00 and 08:00 clinic time, except sign-in codes and booking confirmations. If a 2-hour reminder would fall in those hours, send it the evening before.
- Store times in UTC and show them in the clinic's time zone.
- Keep files private, scan uploads for malware, and share them with short-lived links.

**Urgent requests (chart 6)**
- Every urgent screen shows "Life-threatening? Call {number} now", with the number from the clinic's country (112 in India). Any red flag shows this message before the patient can continue. A clinic is not an emergency department.

## 6. Core data model

Adapt the names to the codebase.

- **Platform:** tenant, user, platform_admin, support_access, country_settings
- **Staff:** staff_member, invite, practitioner_profile, practitioner_specialty, practitioner_service, working_hours, date_override, role_permission
- **Setup:** specialty, specialty_pack, tenant_specialty, clinic_hours, holiday, room, service, service_room, booking_rules, tax_rate, form_template, form_version
- **Patients:** patient, patient_login, family_link, medical_alert, consent, document
- **Booking:** appointment, slot_hold, waiting_list_entry, waiting_list_offer, urgent_request
- **Visit:** visit, vitals, assessment, clinical_note, note_addendum, measurement, prescription, treatment_plan, plan_stage, plan_item, procedure_done
- **Money:** invoice, invoice_line, payment, payment_allocation, refund_request, credit_note, ledger_entry, gateway_event, day_close
- **System:** message, message_template, delivery_attempt, audit_event, data_request

## 7. Look and behaviour

- Clean and simple: white cards on light grey, one blue accent, Inter typeface. Each fact appears once on a screen, with no explainer panels.
- Clinic staff see a left sidebar. Patients see one clear step per screen, with a summary bar and the hold countdown.
- Every list and form needs loading, empty, error and no-permission states.
- Plain English labels, keyboard use, visible focus, readable contrast, and a label on every field.
- The country drives phone format, address fields, currency, time zone and tax label. State and city are dropdowns, with "add a town not listed".

## 8. Phases

**Phase 1: Clinics, staff and access** (charts 2, 3, 4, 15)
Features: PA-01 to 23 · CS-01 to 07, 09, 10, 12, 13, 15 to 19, 34 · ST-01 to 09, 12, 15 to 18 · AD-12 to 15 · SY-10 to 17
Done when: an admin creates a clinic, its owner accepts the invite, finishes setup and adds a practitioner with hours. A test proves one clinic cannot read another clinic's data.

**Phase 2: Booking and front desk** (charts 5, 7, 8, 12, 14)
Build the slot engine and its tests before any booking screen.
Features: CS-08, 11, 14, 20, 21, 23, 25 · ST-10, 11, 13, 14 · FD-01 to 04, 06 to 08, 10 to 16, 18 to 24, 27 · AD-01 to 05 · PP-01 to 06, 08 to 11, 14, 15, 17 to 20, 26, 27, 29, 30 · SY-01 to 05
Done when: a patient books, moves and cancels online, and reception runs a full day with walk-ins. When 50 people try to take one slot at the same moment, exactly one succeeds.

**Phase 3: The clinic visit** (chart 9)
Features: CS-30, 31 · FD-25, 26 · CL-01 to 12, 14 to 18 · PP-16, 24, 25
Done when: a patient goes from check-in to completed procedures and accepts the plan in the portal. Reception cannot open the notes, on screen or through the API.

**Phase 4: Billing and payments** (charts 10, 11, and the deposit part of 5)
Features: CS-22, 26 to 29 · ST-19 · FD-17 · CL-13 · BL-01 to 24 · PP-12, 13, 22, 23 · SY-06 to 09
Done when: one invoice is paid with a deposit, cash and an online link, and the day's totals match. A failed, repeated or unsigned gateway message never marks anything paid.

**Phase 5: Urgent booking, waiting list, reports and data requests** (charts 6, 13, and the rest of 7)
Features: CS-24, 32, 33 · FD-05, 09, 28 to 31 · AD-06 to 11, 16, 17 · PP-07, 21, 28, 31 to 33. Also build the follow-up step in chart 10.
Done when: every feature so far works, and report totals match the ledger.

**Phase 6: Hardening** (all charts)
Features: SY-18 to 20. Run security, load, accessibility, phone-layout and backup-restore tests. Write the setup guide and an admin guide. Add error logging, health checks, and alerts for failed payments and messages.
Done when: the final checks below pass on a staging copy.

## 9. Final checks

Write these as automated end-to-end tests, each in the phase where it first applies.

1. A patient books a free slot and gets a confirmation. The same slot cannot be booked twice.
2. Reception creates a walk-in, reschedules with permission, records attendance and finds past appointments.
3. A practitioner records notes, completes a specialty form and creates a linked treatment plan.
4. An invoice takes a deposit, part payments and mixed methods, and shows the balance and full history.
5. Only verified gateway events confirm online payments.
6. A manager filters and exports collections and appointments. Staff cannot reach data their role does not allow.

## 10. Working assumptions

Make these settings or adapters so they are easy to change: launch in India first (INR, GST, IST), Razorpay as the first gateway with each clinic's own account, hosting in an Indian region, and practitioners working only within clinic hours. Consent wording, tax, record retention and clinical forms need expert review before real patients use the app. Tell me if any of these blocks you.

## Start now

Read the attachments. Then reply with: (a) one line on each chart to show you read it, (b) what already exists in this folder, (c) any contradictions you found, and (d) your phase 1 plan. After that, start building phase 1.
