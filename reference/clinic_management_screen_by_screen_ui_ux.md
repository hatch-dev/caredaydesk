# Universal Multi-Speciality Clinic Management System

## Screen-by-Screen UI/UX Specification

**Version:** 1.0\
**Product:** Universal multi-speciality clinic management platform\
**Frontend direction:** Nuxt.js, Vue 3, responsive web application\
**Design direction:** Professional, calm, accessible healthcare SaaS
interface

------------------------------------------------------------------------

# 1. UX Principles and Global Design System

## 1.1 Design goals

-   Make frequent tasks fast for receptionists and clinical staff.
-   Keep patient identity and appointment context visible where
    relevant.
-   Use consistent navigation and interaction patterns across portals.
-   Show only information and actions permitted to the signed-in user.
-   Separate operational information from confidential clinical
    information.
-   Use clear status labels, meaningful empty states, validation, and
    confirmation.
-   Support desktop-first workflows while remaining usable on tablets
    and mobile devices.

## 1.2 Visual design tokens

  -----------------------------------------------------------------------
  Element                             Direction
  ----------------------------------- -----------------------------------
  Typeface                            Poppins for interface text; ensure
                                      legibility at small sizes

  Primary                             Healthcare blue, for primary
                                      actions and navigation highlights

  Secondary                           Teal or muted cyan for supporting
                                      accents

  Page background                     Very light neutral grey

  Surface                             White cards and panels

  Text                                Dark charcoal primary; muted grey
                                      secondary

  Success                             Green, always paired with a text
                                      label or icon

  Warning                             Amber, always paired with a text
                                      label or icon

  Danger                              Red, reserved for destructive or
                                      urgent states

  Border                              Subtle neutral grey

  Radius                              8--12 px for controls; 12--16 px
                                      for cards

  Icons                               Consistent SVG / Lucide outline
                                      icons

  Density                             Comfortable spacing; compact table
                                      rows only where operationally
                                      useful
  -----------------------------------------------------------------------

Do not rely on colour alone to communicate status. Pair colour with text
and, where useful, an icon.

## 1.3 Global application shell

All authenticated portals should share a consistent shell:

``` text
┌────────────────────────────────────────────────────────────────────┐
│ Clinic logo / branch     Search                  Help  Alerts  User │
├───────────────┬────────────────────────────────────────────────────┤
│ Portal        │ Breadcrumbs                                        │
│ navigation    │ Page title                         Primary action  │
│               │                                                    │
│ Dashboard     │ Filters / tabs / date range                        │
│ Patients      │                                                    │
│ Appointments  │ Main page content                                  │
│ ...           │ Tables / forms / cards / calendar                   │
│               │                                                    │
│ Settings      │                                                    │
└───────────────┴────────────────────────────────────────────────────┘
```

### Header

-   Clinic logo and clinic name.
-   Branch selector if the user has access to multiple branches.
-   Global search with permission-aware results.
-   Notifications.
-   Help / support.
-   User avatar, role, profile, preferences, and sign out.

### Sidebar

-   Collapsible on desktop.
-   Drawer navigation on mobile.
-   Active item clearly highlighted.
-   Group related navigation items.
-   Show navigation based on permissions.
-   Preserve expanded/collapsed state during navigation.

### Page header

-   Breadcrumb.
-   Clear page title and optional description.
-   Main action on the right.
-   Secondary actions in an overflow menu where appropriate.

### Common list-page pattern

-   Page title and create action.
-   Search input.
-   Filters and saved views where useful.
-   Result count.
-   Sortable table.
-   Row actions.
-   Pagination and page-size control.
-   Clear no-results and no-data states.
-   Export action only for authorised users.

### Common form pattern

-   Group fields into meaningful sections.
-   Use inline validation and clear error summaries.
-   Mark required fields.
-   Preserve entered data when validation fails.
-   Warn before leaving a form with unsaved changes.
-   Use a review step for high-impact actions.
-   Show save state and success confirmation.

------------------------------------------------------------------------

# 2. Authentication and Access Screens

## 2.1 Sign-in screen

**Purpose:** Secure entry for all user roles.

**Layout** - Left: clinic branding, short product statement, optional
illustration. - Right: sign-in card.

**Components** - Email / username. - Password with show/hide. - Remember
this device, subject to security policy. - Sign in button. - Forgot
password link. - Support contact. - Optional organisation / clinic
identifier for SaaS deployments.

**Interactions** - Validate required fields. - Show generic
authentication errors without revealing whether an account exists. -
Rate-limit repeated attempts. - Redirect to the user's authorised
landing dashboard after successful login. - Require MFA for privileged
accounts if configured.

## 2.2 Forgot password

-   Email / username field.
-   Submit reset request.
-   Neutral confirmation message.
-   Link back to sign in.

## 2.3 Reset password

-   New password.
-   Confirm password.
-   Password policy guidance.
-   Save new password.
-   Expired or invalid token state.

## 2.4 MFA verification

-   Verification code input.
-   Resend option with cooldown.
-   Recovery method where enabled.
-   Clear error and lockout states.

## 2.5 First-time account setup

-   Verify invitation.
-   Set password.
-   Configure MFA if required.
-   Accept applicable policies.
-   Confirm profile information.
-   Show assigned clinic, branch, role, and onboarding instructions.

------------------------------------------------------------------------

# 3. Clinic Owner Portal

## 3.1 Owner dashboard

**Purpose:** Give the owner a high-level operational and business view
of the clinic.

**Top controls** - Branch selector: All branches / selected branch. -
Date range: Today, 7 days, 30 days, custom. - Refresh / last updated
indicator. - Export dashboard, subject to permission.

**Summary cards** - Registered patients. - New patients in selected
period. - Appointments today. - Completed consultations. - Practitioner
count. - Staff count. - Net collections. - Outstanding balances.

**Dashboard sections** 1. Appointment trend chart. 2. Collections and
refunds chart. 3. Revenue by speciality. 4. Appointment status
breakdown. 5. Practitioner utilisation. 6. Branch comparison, where
applicable. 7. Pending approvals. 8. Operational alerts. 9. Recent
activity.

**Interactions** - Selecting a metric opens its filtered detail list. -
Selecting a chart segment opens the relevant report. - Branch and date
filters update all applicable widgets. - Every metric has a tooltip
defining its calculation. - Show loading, empty, error, and stale-data
states.

**Important:** Clearly distinguish collections, invoiced amounts,
refunds, expenses, and operating result. Do not label collections as
profit.

## 3.2 Owner patient directory

**Table columns** - Patient ID. - Patient name. - Age / date of birth,
where permitted. - Contact number, where permitted. - Registration
date. - Last visit. - Branch. - Patient status. - Actions.

**Filters** - Branch. - Registration date. - Last visit. - Active /
inactive. - Assigned practitioner, where relevant.

**Actions** - Open patient profile. - Edit demographic information, if
permitted. - View appointment history. - Export selected records, if
permitted. - Merge duplicate records through a controlled workflow.

## 3.3 Owner patient profile

**Header** - Patient name and ID. - Profile image / initials. - Contact
details. - Alerts visible to this role. - Edit action if permitted.

**Tabs** 1. Overview. 2. Appointments. 3. Encounters. 4. Medical
history. 5. Prescriptions. 6. Diagnostics. 7. Billing. 8. Documents and
consent. 9. Activity log.

**Overview layout** - Patient summary card. - Upcoming appointment. -
Recent visits. - Relevant alerts. - Recent invoices. - Quick links to
permitted sections.

**Privacy behaviour** - Hide restricted clinical content. - Show an
access-denied explanation where appropriate. - Log access to sensitive
records. - Do not expose clinical notes in general owner lists or
dashboard previews unless explicitly authorised.

## 3.4 Branch management

**List screen** - Branch name and code. - Address. - Branch manager. -
Departments. - Practitioner count. - Status. - Actions.

**Create / edit branch form** - Branch name and code. - Contact
information. - Address and map location if required. - Operating
hours. - Holidays. - Time zone. - Branch manager. - Active status.

**Branch detail tabs** - Overview. - Departments. - Practitioners. -
Staff. - Rooms and resources. - Working hours. - Services. - Reports.

## 3.5 Department and speciality management

**List screen** - Department. - Specialities. - Assigned
practitioners. - Services. - Branch availability. - Status.

**Create department** - Department name. - Description. - Branch
assignment. - Department head. - Status.

**Speciality configuration** - Speciality name. - Department. -
Description. - Practitioner eligibility labels. - Default consultation
duration. - Default appointment type. - Clinical template
associations. - Services. - Active status.

Allow one practitioner to have multiple specialities where the clinic
permits it.

## 3.6 Practitioner management

**List columns** - Practitioner name. - Registration / professional
identifier where required. - Speciality. - Department. - Branch. -
Consultation fee. - Availability. - Status.

**Practitioner profile tabs** - Profile. - Specialities. - Branch
assignments. - Services and fees. - Schedule. - Leave. - Appointments. -
Performance. - Documents.

**Create practitioner form** - Personal and contact details. -
Professional details. - Qualifications and identifiers. -
Specialities. - Departments and branches. - Services and consultation
fees. - Working hours. - Account and role assignment. - Required
document uploads.

## 3.7 Staff and teams

**Staff list** - Name. - Employee ID. - Role. - Team. - Branch. -
Reporting manager. - Employment status.

**Staff profile** - Personal details. - Employment details. - Role and
permissions. - Branch and department. - Team membership. - Working
hours. - Leave history. - Attendance. - Activity history.

**Team screens** - Team list. - Create team. - Team lead. - Team
members. - Assigned practitioners / departments. - Team schedule.

## 3.8 Owner finance overview

**Summary cards** - Invoiced amount. - Payments collected. - Refunds. -
Outstanding receivables. - Recorded expenses. - Operating result, only
if supported by complete accounting definitions.

**Sections** - Revenue trend. - Revenue by speciality. - Revenue by
practitioner. - Revenue by branch. - Payment method breakdown. - Expense
category breakdown. - Recent transactions. - Pending approvals.

**Filters** - Date range. - Branch. - Speciality. - Practitioner. -
Payment method. - Transaction status.

## 3.9 Expenses and approvals

**Approval inbox** - Request ID. - Request type. - Requested by. -
Branch. - Amount, where relevant. - Submitted date. - Current status.

**Approval detail** - Request summary. - Supporting documents. - Related
transaction. - Previous decisions. - Comments. - Approve, reject, or
request clarification.

Require a reason for rejection and record every decision in the audit
trail.

## 3.10 Owner reports and analytics

**Report catalogue** - Patients. - Appointments. - Practitioner
utilisation. - Department performance. - Revenue and collections. -
Outstanding balances. - Expenses. - Refunds. - Inventory. - Staff
attendance and leave.

**Report builder controls** - Report type. - Date range. - Branch. -
Speciality. - Practitioner. - Grouping. - Columns. - Export format.

Show the report definition, generated time, and data scope. Restrict
exports according to role and privacy policy.

## 3.11 Owner roles and permissions

**Role list** - Role name. - Description. - Assigned users. - Scope. -
Status.

**Permission editor** - Module groups. - View / create / update /
delete. - Approve / sign / release / export. - Branch or department
scope. - Sensitive-data access.

Use permission presets as starting points, not as a substitute for
explicit review. Prevent an administrator from granting permissions
beyond their own authority.

## 3.12 Owner audit log

**Table columns** - Date and time. - User. - Action. - Module. - Record
reference. - Branch. - Result. - Source / device details where
appropriate.

**Filters** - User. - Action. - Module. - Date. - Branch. - Record
reference.

Audit records should be append-only for ordinary application users.

------------------------------------------------------------------------

# 4. Clinic Admin Portal

## 4.1 Admin dashboard

-   Today's appointments.
-   Waiting patients.
-   Practitioner availability.
-   New patient registrations.
-   Pending tasks.
-   Staff on leave.
-   Collection summary if authorised.
-   Alerts and recent activity.

## 4.2 Admin patient management

Reuse the patient directory and profile patterns, but show only the
fields and actions allowed by admin permissions.

## 4.3 Admin appointment management

-   Calendar and list views.
-   Create and edit appointments.
-   Practitioner and room assignment.
-   Slot availability.
-   Check-in and queue status.
-   Reschedule and cancellation.
-   Appointment status history.

## 4.4 Admin service catalogue

**List columns** - Service name. - Department / speciality. -
Duration. - Price. - Branch availability. - Status.

**Create / edit form** - Service name and code. - Description. -
Category. - Speciality. - Default duration. - Price and tax
configuration. - Required room / resource. - Branch availability. -
Active status.

## 4.5 Admin clinic configuration

Sections: - Clinic profile. - Branches. - Departments and
specialities. - Appointment rules. - Working hours and holidays. -
Notifications. - Invoice numbering and layout. - Document templates. -
Integrations. - Security settings available to the role.

------------------------------------------------------------------------

# 5. Receptionist Portal

## 5.1 Receptionist dashboard

**Top summary** - Today's bookings. - Checked-in patients. - Waiting
patients. - Completed visits. - Cancelled / no-show appointments.

**Main layout** - Today's appointment timeline. - Live waiting queue. -
Practitioner availability. - Quick patient search. - Quick actions:
Register patient, Book appointment, Walk-in.

## 5.2 Patient registration screen

Use a guided form with clear sections.

**Section 1: Identity** - Full name. - Date of birth. - Gender, where
required. - Patient photograph, optional. - Existing patient lookup.

**Section 2: Contact** - Mobile. - Email. - Address.

**Section 3: Emergency contact** - Name. - Relationship. - Phone.

**Section 4: Patient-provided information** - Reason for visit. -
Relevant alerts or history requested by the clinic. - Preferred
communication method.

**Section 5: Consent and documents** - Required consent. - Privacy
notice acknowledgement. - Supporting document uploads.

**Footer actions** - Save draft. - Register patient. - Register and book
appointment.

Avoid collecting unnecessary sensitive information at reception.

## 5.3 Patient search screen

-   Search by patient ID, name, phone, or other approved identifier.
-   Show possible duplicate matches.
-   Display limited identifying details.
-   Open patient profile after identity verification.
-   Start registration if no match exists.

## 5.4 Appointment calendar

**Views** - Day. - Week. - Month. - Agenda.

**Filters** - Branch. - Department. - Speciality. - Practitioner. -
Appointment status. - Appointment type.

**Calendar item** - Time. - Patient name or privacy-safe label. -
Practitioner. - Appointment type. - Status indicator.

Selecting an appointment opens a side panel with summary and permitted
actions.

## 5.5 Book appointment screen

Use a stepper:

1.  Patient.
2.  Department and speciality.
3.  Practitioner.
4.  Service / appointment type.
5.  Date and slot.
6.  Booking information.
7.  Payment / deposit.
8.  Review and confirm.

**Booking information** - Reason for appointment. - Patient-submitted
symptoms or notes. - Questionnaire answers. - Relevant uploaded
documents. - Preferred contact method.

**Review screen** - Patient details. - Practitioner and speciality. -
Branch. - Date and time. - Duration. - Fee. - Payment requirement. -
Cancellation policy.

## 5.6 Appointment detail screen

**Header** - Appointment reference. - Patient name and ID. - Appointment
status. - Date and time.

**Sections** - Patient contact details. - Booking information. -
Department and speciality. - Practitioner. - Service and duration. -
Uploaded booking documents. - Payment summary. - Status history. -
Reception notes.

**Actions** - Check in. - Reschedule. - Cancel. - Mark no-show. -
Collect payment. - Print / send confirmation.

Do not display confidential practitioner notes to reception unless
separately authorised.

## 5.7 Check-in screen

-   Verify patient identity.
-   Verify appointment.
-   Confirm contact details if needed.
-   Confirm arrival time.
-   Check payment / deposit requirement.
-   Record special assistance needs.
-   Add to queue.
-   Show check-in confirmation.

## 5.8 Waiting queue screen

**Columns** - Queue number. - Patient. - Appointment time. -
Practitioner. - Check-in time. - Waiting duration. - Priority, where
clinically assigned. - Queue status.

**Actions** - Call patient. - Mark arrived in consultation room. -
Return to waiting. - Transfer queue according to policy. - Mark
consultation started when practitioner confirms.

Reception staff must not assign clinical urgency unless trained and
authorised under clinic policy.

## 5.9 Walk-in registration

A simplified flow: 1. Search / register patient. 2. Select speciality.
3. Select available practitioner or queue. 4. Capture visit reason. 5.
Create walk-in appointment / encounter request. 6. Collect applicable
fee or deposit. 7. Check in and add to queue.

## 5.10 Reception payments

-   Search invoice / patient.
-   View amount due.
-   Select payment method.
-   Enter transaction reference where applicable.
-   Record full or partial payment.
-   Print / send receipt.
-   Show remaining balance.

------------------------------------------------------------------------

# 6. Practitioner Portal

## 6.1 Practitioner dashboard

**Summary** - Today's appointments. - Waiting patients. -
In-consultation patients. - Completed consultations. - Follow-ups due.

**Main panels** - Personal schedule. - Patient queue. - Recent
patients. - Pending diagnostic results. - Draft encounters. - Follow-up
reminders.

## 6.2 Practitioner calendar

-   Day / week / month / agenda.
-   Appointment status.
-   Branch and room.
-   Appointment type.
-   Availability blocks.
-   Leave and schedule exceptions.

## 6.3 Practitioner patient queue

**Columns** - Queue number. - Patient. - Appointment time. - Check-in
time. - Waiting duration. - Relevant alert indicator. - Queue status.

Actions: - Open patient. - Start consultation. - Review patient
history. - Mark unable to attend / return to queue with reason.

## 6.4 Practitioner patient profile

**Header** - Patient name and ID. - Age / date of birth. - Relevant
clinical alerts. - Allergies. - Current medications.

**Tabs** - Overview. - Medical history. - Encounters. - Medications. -
Diagnostics. - Documents. - Care plans.

**Clinical summary** - Previous diagnoses. - Relevant observations. -
Recent results. - Previous prescriptions. - Outstanding follow-ups.

## 6.5 Consultation workspace

This is the main clinical screen and should minimise navigation.

**Suggested layout**

``` text
┌────────────────────────────────────────────────────────────────┐
│ Patient identity | Alerts | Appointment | Save status          │
├─────────────────────┬──────────────────────────────────────────┤
│ Patient context     │ Current encounter                        │
│                     │                                          │
│ Medical history     │ Presenting complaint                     │
│ Allergies           │ History                                  │
│ Medications         │ Vitals                                   │
│ Previous visits     │ Speciality examination                   │
│ Recent reports      │ Findings / diagnosis                     │
│                     │ Treatment plan                           │
│                     │ Prescription / tests / referral          │
├─────────────────────┴──────────────────────────────────────────┤
│ Save draft          Sign / Finalise encounter                  │
└────────────────────────────────────────────────────────────────┘
```

**Encounter sections** 1. Presenting complaint. 2. History of present
illness. 3. Relevant medical / family / social history. 4. Allergies and
medication reconciliation. 5. Vitals and observations. 6.
Speciality-specific examination. 7. Clinical findings. 8. Diagnosis. 9.
Treatment / care plan. 10. Prescription. 11. Diagnostic orders. 12.
Procedures and referrals. 13. Follow-up instructions. 14. Attachments.

**Interactions** - Autosave draft with visible save status. - Validate
required fields. - Allow authorised template selection. - Show warnings
for relevant allergies. - Preview generated documents. - Require
confirmation before signing. - Preserve signed content; corrections use
an auditable addendum.

## 6.6 Dynamic speciality form screen

**Template selector** - Speciality. - Template name. - Version. -
Status.

**Form builder for authorised administrators** - Add section. - Add
field. - Choose field type. - Configure label, help text, units,
validation, and required status. - Configure conditional visibility. -
Reorder sections and fields. - Preview desktop and tablet layout. - Save
draft. - Submit for review. - Publish a new version.

**Clinical use** - Display the active template version. - Keep completed
values if the user navigates between sections. - Identify required
unanswered fields. - Preserve the version used for the encounter.

## 6.7 Diagnosis screen

-   Search configured diagnosis catalogue.
-   Add primary and secondary diagnoses.
-   Add notes.
-   Mark status where supported.
-   Link diagnosis to encounter.
-   Avoid presenting automated suggestions as confirmed diagnoses.

## 6.8 Prescription screen

**Medicine selection** - Search catalogue. - Medicine name and
strength. - Form. - Dose. - Route. - Frequency. - Duration. -
Quantity. - Instructions.

**Footer** - Save draft. - Preview. - Sign and issue.

Show relevant allergy and medication warnings. Do not silently
substitute medicines.

## 6.9 Diagnostic order screen

-   Search test / imaging catalogue.
-   Select order.
-   Enter clinical indication.
-   Set priority according to policy.
-   Add instructions.
-   Review charges if visible to practitioner.
-   Submit order.

## 6.10 Follow-up screen

-   Follow-up required toggle.
-   Suggested date / interval.
-   Follow-up reason.
-   Preferred practitioner.
-   Branch.
-   Patient instructions.
-   Create appointment or send recommendation to reception.

------------------------------------------------------------------------

# 7. Nurse / Clinical Assistant Portal

## 7.1 Nurse dashboard

-   Assigned patients.
-   Patients awaiting vitals.
-   Active clinical tasks.
-   Completed tasks.
-   Alerts requiring practitioner attention.

## 7.2 Assigned patient list

-   Patient.
-   Appointment.
-   Practitioner.
-   Task.
-   Priority assigned by authorised clinician.
-   Status.

## 7.3 Vitals recording screen

**Patient identity banner** - Patient name and ID. - Appointment. -
Relevant safety alerts.

**Fields, as applicable** - Blood pressure. - Pulse. - Temperature. -
Respiratory rate. - Oxygen saturation. - Height. - Weight. - Pain
score. - Blood glucose, where required.

**Additional fields** - Measurement time. - Measurement unit. - Device /
method, if required. - Notes. - Recorded by.

Show unit labels and validation ranges. Flag unusual values for review
according to configured clinical policy; do not make an independent
diagnosis.

## 7.4 Nursing task screen

-   Task title and instructions.
-   Patient.
-   Assigned practitioner.
-   Due time.
-   Checklist.
-   Completion notes.
-   Escalation action.
-   Status history.

------------------------------------------------------------------------

# 8. Laboratory and Diagnostics Portal

## 8.1 Diagnostics dashboard

-   New orders.
-   Awaiting collection.
-   Samples in progress.
-   Results pending.
-   Results awaiting verification.
-   Completed orders.

## 8.2 Diagnostic order list

Columns: - Order reference. - Patient. - Ordering practitioner. - Test /
study. - Priority. - Ordered date. - Status.

Filters: - Branch. - Test type. - Practitioner. - Priority. - Status. -
Date range.

## 8.3 Diagnostic order detail

-   Patient and encounter context.
-   Ordered tests.
-   Clinical indication.
-   Collection instructions.
-   Status timeline.
-   Assigned technician.
-   Attachments.

## 8.4 Sample collection screen

-   Order and patient identifiers.
-   Sample type.
-   Sample ID / barcode.
-   Collection time.
-   Collector.
-   Collection notes.
-   Rejection reason if not accepted.

## 8.5 Result entry screen

-   Test name.
-   Result value.
-   Unit.
-   Reference range.
-   Interpretation field where appropriate.
-   Attachment / report.
-   Entered by.
-   Verification status.

## 8.6 Result verification and release

-   Review result and supporting report.
-   Verify or return for correction.
-   Record verifier and timestamp.
-   Release to practitioner according to policy.
-   Release to patient only when permitted.
-   Maintain result amendment history.

------------------------------------------------------------------------

# 9. Pharmacy and Inventory Portal

## 9.1 Pharmacy dashboard

-   Prescriptions awaiting dispensing.
-   Dispensing in progress.
-   Low-stock items.
-   Near-expiry batches.
-   Expired stock.
-   Recent stock movements.

## 9.2 Medicine catalogue

Columns: - Medicine. - Strength / form. - Category. - Current stock. -
Reorder level. - Status.

Medicine form: - Name and generic name where used. - Strength. - Form. -
Unit. - Category. - Manufacturer. - Storage details. - Reorder level. -
Active status.

## 9.3 Prescription dispensing

-   Patient and prescription reference.
-   Prescribed items.
-   Available batches.
-   Batch expiry.
-   Quantity prescribed.
-   Quantity dispensed.
-   Substitution workflow, if legally and clinically permitted.
-   Partial fulfilment reason.
-   Dispensing confirmation.

## 9.4 Inventory stock

-   Item.
-   Batch.
-   Expiry.
-   Available quantity.
-   Reserved quantity, if used.
-   Location.
-   Reorder status.

## 9.5 Purchase orders

-   Supplier.
-   Items.
-   Quantities.
-   Purchase price.
-   Expected delivery.
-   Approval state.
-   Goods received.
-   Invoice reference.

## 9.6 Stock adjustment

-   Item and batch.
-   Adjustment type.
-   Quantity.
-   Reason.
-   Supporting document.
-   Approver if required.

Every stock change should create an immutable inventory transaction
record.

------------------------------------------------------------------------

# 10. Accountant / Finance Portal

## 10.1 Finance dashboard

-   Invoices issued.
-   Payments collected.
-   Outstanding balances.
-   Refunds.
-   Daily collections.
-   Payment reconciliation status.

## 10.2 Invoice list

Columns: - Invoice number. - Patient. - Date. - Amount. - Paid. -
Balance. - Status.

Actions: - View. - Record payment. - Print / send. - Request
adjustment. - Refund through approved process.

## 10.3 Invoice detail

-   Patient and visit reference.
-   Itemised services.
-   Taxes and discounts.
-   Total.
-   Payment allocations.
-   Balance.
-   Transaction history.
-   Notes.

## 10.4 Record payment

-   Invoice.
-   Amount.
-   Payment method.
-   Transaction reference.
-   Payment date.
-   Received by.
-   Confirmation.

Prevent duplicate transaction references where appropriate and show the
remaining balance after allocation.

## 10.5 Expenses

-   Expense category.
-   Vendor.
-   Branch.
-   Amount.
-   Date.
-   Description.
-   Supporting documents.
-   Submitted / approved / rejected status.

## 10.6 Reconciliation

-   Payment provider / cash account.
-   Statement reference.
-   Internal transaction.
-   Match status.
-   Difference.
-   Resolution notes.

------------------------------------------------------------------------

# 11. Patient Portal

## 11.1 Patient home dashboard

-   Welcome and patient ID.
-   Upcoming appointment.
-   Book appointment action.
-   Recent prescriptions.
-   Released reports.
-   Outstanding invoices.
-   Follow-up reminders.

## 11.2 Patient profile

-   Personal information.
-   Contact details.
-   Emergency contact.
-   Communication preferences.
-   Consent settings.
-   Update request workflow for fields requiring staff verification.

## 11.3 Book appointment

Use a simple step-by-step flow: 1. Select speciality. 2. Select
practitioner or first available. 3. Select branch. 4. Select service. 5.
Select date and time. 6. Enter reason and required booking information.
7. Review fee and policy. 8. Confirm booking / payment.

## 11.4 My appointments

-   Upcoming.
-   Past.
-   Cancelled.

Appointment detail: - Clinic and branch. - Practitioner. - Speciality. -
Date and time. - Booking reason. - Status. - Instructions. - Reschedule
/ cancel actions where allowed.

## 11.5 Medical records

Tabs: - Visit summaries. - Prescriptions. - Released lab reports. -
Imaging reports. - Care plans. - Documents.

Only publish records that are approved for patient access.

## 11.6 Payments and invoices

-   Invoice list.
-   Invoice detail.
-   Payment status.
-   Pay now, if online payments are enabled.
-   Download receipt.

## 11.7 Notifications and preferences

-   Appointment reminders.
-   Report availability.
-   Billing notifications.
-   Preferred channel.
-   Consent and opt-out controls.

------------------------------------------------------------------------

# 12. Shared Operational Screens

## 12.1 Notification centre

-   Unread / all.
-   Category.
-   Date.
-   Related record.
-   Mark read.
-   Open related page.

Keep sensitive clinical content out of notification previews.

## 12.2 Global search

Search only records the user is authorised to discover: - Patients. -
Appointments. - Practitioners. - Invoices. - Diagnostic orders. -
Prescriptions, if permitted.

Show result type, safe identifying information, and direct navigation.

## 12.3 User profile and preferences

-   Name and contact details.
-   Profile image.
-   Password change.
-   MFA settings.
-   Language.
-   Time zone.
-   Notification preferences.
-   Active sessions, where supported.

## 12.4 Help and support

-   Help articles.
-   Contact support.
-   Report an issue.
-   User guide.
-   System status, if available.

------------------------------------------------------------------------

# 13. Responsive Behaviour

## Desktop

-   Persistent sidebar.
-   Multi-column dashboards.
-   Full tables with filters.
-   Side panels for quick details.
-   Calendar with full time grid.

## Tablet

-   Collapsible sidebar.
-   Two-column cards where possible.
-   Tables with horizontal scrolling or prioritised columns.
-   Calendar adapted to agenda or compact week view.

## Mobile

-   Bottom navigation or compact drawer for key tasks.
-   Single-column forms.
-   Large touch targets.
-   Sticky primary action where useful.
-   Appointment agenda instead of dense calendar grid.
-   Patient and clinical context kept visible.
-   Avoid wide tables; use cards or responsive row details.

Clinical users should be able to review and save work safely on smaller
screens without accidental signing or data loss.

------------------------------------------------------------------------

# 14. System States and Interaction Requirements

Every data-driven screen must support:

-   Initial loading.
-   Skeleton loading where appropriate.
-   Empty state with a useful next action.
-   Search with no results.
-   Validation errors.
-   Permission denied.
-   Session expired.
-   Network failure.
-   Server error with retry guidance.
-   Save in progress.
-   Save successful.
-   Unsaved changes.
-   Conflict / stale record warning.
-   Archived / inactive record.

### Destructive actions

For delete, deactivate, cancel, refund, merge, or void actions: -
Explain the consequence. - Ask for confirmation. - Require a reason when
appropriate. - Check dependencies. - Record the actor and timestamp. -
Prefer archive / deactivate over hard deletion where records must be
retained.

------------------------------------------------------------------------

# 15. Accessibility and Usability Checklist

-   Use semantic labels for all form controls.
-   Ensure keyboard navigation.
-   Show visible focus indicators.
-   Maintain readable contrast.
-   Do not communicate status using colour alone.
-   Use clear, plain-language labels.
-   Provide accessible validation messages.
-   Support zoom and responsive text.
-   Use descriptive icon labels and tooltips.
-   Keep button labels action-oriented.
-   Avoid overly dense dashboards.
-   Confirm high-impact clinical and financial actions.
-   Keep date, time, currency, and units consistent with clinic locale.

------------------------------------------------------------------------

# 16. Screen Inventory and Build Order

    Order Portal                 Screen                                       Priority
  ------- ---------------------- -------------------------------------------- ----------
        1 Shared                 Sign in / password recovery                  P0
        2 Shared                 Global application shell                     P0
        3 Owner                  Dashboard                                    P0
        4 Owner / Admin          Branch, department, speciality setup         P0
        5 Owner / Admin          Users, roles, permissions                    P0
        6 Reception              Patient registration and search              P0
        7 Reception              Appointment calendar and booking             P0
        8 Reception              Appointment detail, check-in, queue          P0
        9 Practitioner           Dashboard and queue                          P0
       10 Practitioner           Patient profile and consultation workspace   P0
       11 Practitioner / Admin   Clinical template management                 P0
       12 Finance                Invoice and payment                          P0
       13 Patient                Appointment and record views                 P1
       14 Nurse                  Vitals and task management                   P1
       15 Diagnostics            Orders, collection, results                  P1
       16 Pharmacy               Catalogue, dispensing, inventory             P1
       17 Owner / Finance        Expenses and approvals                       P1
       18 Owner                  Reports and analytics                        P1
       19 Owner / Admin          Staff, teams, leave, attendance              P1
       20 Shared                 Notifications and audit log                  P1
       21 Owner                  Advanced multi-branch analytics              P2
       22 Patient                Online payment and advanced self-service     P2
       23 Shared                 Advanced integrations and automation         P2

**Priority definitions** - P0: Required for the first usable clinic
workflow. - P1: Important operational expansion. - P2: Advanced
capability after core workflows are stable.

------------------------------------------------------------------------

# 17. UI Design Acceptance Criteria

A screen is ready for development sign-off when:

1.  Its purpose and primary user are clear.
2.  All fields and actions are defined.
3.  Permission requirements are documented.
4.  Loading, empty, error, and success states are designed.
5.  Form validation and unsaved-change behaviour are specified.
6.  Responsive behaviour is documented.
7.  Navigation to related screens is defined.
8.  Sensitive information is hidden from unauthorised roles.
9.  High-impact actions have confirmation and audit requirements.
10. The screen is consistent with the shared design system.

------------------------------------------------------------------------

# 18. Recommended Design and Development Sequence

1.  Finalise design tokens and shared application shell.
2.  Design authentication and role-based navigation.
3.  Design owner and admin setup screens.
4.  Design patient registration and patient profile.
5.  Design appointment calendar, booking, check-in, and queue.
6.  Design practitioner dashboard and consultation workspace.
7.  Design dynamic speciality form builder and clinical templates.
8.  Design invoice and payment workflows.
9.  Design nurse, diagnostic, pharmacy, and patient screens.
10. Design reports, approvals, audit logs, and advanced settings.
11. Validate every portal against the permission matrix.
12. Prototype the complete patient journey before implementation.

**Final UX principle:** The platform should feel like one coherent
application, not a collection of unrelated portals. Each role should see
a focused workspace, while all authorised roles work from the same
reliable patient, appointment, clinical, and financial records.
