# Universal Multi-Speciality Clinic Management System

## Product Workflow, Functional Specification, and Project Structure

**Document type:** Product and implementation blueprint\
**Version:** 1.0\
**Scope:** Multi-speciality clinic management, with support for multiple
departments, practitioners, branches, and role-based portals.

------------------------------------------------------------------------

## 1. Product Vision

Build a configurable clinic management platform that supports a broad
range of medical specialities through one centralised system. The
platform must connect clinic ownership and administration with
reception, practitioners, nurses, diagnostic teams, pharmacy, accounts,
and patients.

The system must not assume that every speciality follows the same
consultation process. Shared clinic workflows should be standardised,
while speciality-specific clinical forms, examinations, procedures, and
templates should be configurable.

### Primary objectives

-   Manage the complete patient journey from registration to follow-up.
-   Provide separate, permission-controlled portals for each user role.
-   Give the Clinic Owner a consolidated view of clinic operations and
    records.
-   Support multiple specialities and configurable clinical workflows.
-   Maintain a reliable longitudinal patient record.
-   Connect appointments, consultations, prescriptions, diagnostics,
    billing, and inventory.
-   Provide operational and financial reporting.
-   Protect sensitive clinical information with access controls and
    audit trails.
-   Allow future expansion to multiple branches and SaaS tenants.

------------------------------------------------------------------------

## 2. Product and Organisation Structure

Recommended hierarchy:

``` text
Platform (if SaaS deployment)
└── Clinic / Tenant
    ├── Branches
    │   ├── Departments
    │   │   ├── Specialities
    │   │   ├── Practitioners
    │   │   └── Services
    │   ├── Rooms / Resources
    │   └── Staff
    ├── Patients
    ├── Appointments
    ├── Clinical Records
    ├── Diagnostics
    ├── Pharmacy / Inventory
    ├── Billing / Finance
    └── Reports / Audit Logs
```

### Key design rule

A speciality is a configurable clinical category, not a separate
application. Each practitioner can be assigned one or more specialities,
branches, services, schedules, and clinical templates.

------------------------------------------------------------------------

## 3. Portals and Roles

### 3.1 Clinic Owner Portal

The Clinic Owner has the highest clinic-level business and operational
oversight.

**Main responsibilities** - View clinic-wide dashboard and
performance. - View and manage branches, departments, and
specialities. - View patient directory and authorised patient records. -
Manage practitioners, staff, teams, and role assignments. - Review
appointments and clinic schedules. - View revenue, expenses, payments,
refunds, and outstanding balances. - Review operational and financial
reports. - Configure clinic policies and settings. - Review audit logs
and important system activity. - Approve configured requests such as
expenses, refunds, or leave.

**Important boundary:** Owner access to clinical records must follow
applicable privacy rules and clinic policy. Business ownership should
not automatically mean unrestricted access to every sensitive clinical
detail. Clinical access should be explicitly permissioned and audited.

### 3.2 Clinic Admin Portal

-   Manage day-to-day clinic operations.
-   Maintain departments, specialities, services, and schedules.
-   Create and manage staff accounts within assigned permissions.
-   Manage appointment settings and operational workflows.
-   Maintain clinic information and templates.
-   Review operational reports.
-   Escalate approvals to the owner where required.

### 3.3 Receptionist Portal

-   Register and search patients.
-   Create, update, reschedule, and cancel appointments.
-   View practitioner availability.
-   Manage walk-ins and patient check-in.
-   Manage the waiting queue.
-   View booking information submitted by the patient.
-   Collect payments where authorised.
-   Generate invoices and receipts.
-   Send appointment confirmations and reminders.
-   Track appointment status and patient arrival.

Receptionists should see the information needed to perform their duties,
including booking reason and relevant patient-provided details.
Sensitive clinical notes should remain restricted unless explicitly
authorised.

### 3.4 Practitioner Portal

-   View personal schedule and assigned patient queue.
-   Open patient profiles and authorised medical history.
-   Review previous consultations, allergies, medications, and relevant
    reports.
-   Record consultation notes and examination findings.
-   Record diagnosis and treatment plans.
-   Create and sign prescriptions.
-   Request laboratory tests, imaging, or referrals.
-   Record procedures and follow-up instructions.
-   Close or complete consultations.

### 3.5 Nurse / Clinical Assistant Portal

-   View assigned patients and tasks.
-   Record vital signs and measurements.
-   Prepare patients for consultations and procedures.
-   Record nursing observations.
-   Update task status.
-   Escalate relevant observations to practitioners.

### 3.6 Lab / Diagnostic Portal

-   Receive diagnostic orders.
-   Manage sample collection and tracking.
-   Record results.
-   Upload diagnostic reports and images.
-   Submit results for verification or practitioner review.
-   Track pending and completed tests.

### 3.7 Pharmacy / Inventory Portal

-   Maintain medicine and product catalogue.
-   Manage suppliers, purchase orders, stock, batches, and expiry dates.
-   Dispense prescribed medicines where applicable.
-   Record stock adjustments and returns.
-   Monitor low stock and expired items.
-   Provide inventory and dispensing reports.

### 3.8 Accountant / Finance Portal

-   Manage invoices and receipts.
-   Record payments, refunds, and adjustments.
-   Reconcile transactions.
-   Manage approved expenses.
-   Review outstanding balances.
-   Generate financial reports.
-   Apply only the financial permissions assigned by the owner.

### 3.9 Patient Portal

-   Register or sign in.
-   Manage personal and contact details.
-   Book, reschedule, or cancel appointments according to clinic policy.
-   View appointment status and instructions.
-   View prescriptions and released reports.
-   View invoices, payment status, and receipts.
-   Request follow-ups.
-   Upload requested documents.
-   Manage consent and communication preferences.

------------------------------------------------------------------------

## 4. Core End-to-End Patient Workflow

``` mermaid
flowchart TD
    A[Patient discovers clinic] --> B{Booking channel}
    B -->|Online| C[Patient submits booking]
    B -->|Reception / Walk-in| D[Receptionist registers or finds patient]
    C --> E[Booking details received]
    D --> F[Appointment created]
    E --> F
    F --> G[Slot and practitioner validation]
    G --> H[Appointment confirmed]
    H --> I[Reminder / notification]
    I --> J[Patient arrives]
    J --> K[Reception check-in]
    K --> L[Waiting queue]
    L --> M[Clinical assistant records vitals if required]
    M --> N[Practitioner consultation]
    N --> O[Diagnosis and care plan]
    O --> P{Further action required?}
    P -->|Lab / Imaging| Q[Diagnostic order and result]
    Q --> R[Practitioner reviews result]
    P -->|Prescription| S[Prescription issued]
    R --> T[Finalise consultation]
    S --> T
    P -->|Referral / Procedure| U[Referral or procedure workflow]
    U --> T
    T --> V[Billing and payment]
    V --> W[Discharge / visit completion]
    W --> X[Follow-up and reminders]
```

### Workflow principles

1.  One patient should have one unique patient identity within a clinic
    or tenant.
2.  A patient may have many appointments and consultations.
3.  An appointment is not the same as a consultation.
4.  Clinical records should be created and signed by authorised clinical
    users.
5.  Billing records must remain traceable to the relevant appointment,
    consultation, service, or order.
6.  A cancelled appointment must not be treated as a completed
    consultation.
7.  Follow-up appointments should retain links to the previous
    consultation.

------------------------------------------------------------------------

## 5. Patient Registration and Profile Workflow

### Registration sources

-   Receptionist-created registration.
-   Patient self-registration.
-   Online appointment booking.
-   Walk-in registration.
-   Approved import from an existing clinic system.

### Registration steps

1.  Search for an existing patient using approved identifiers and
    matching details.
2.  If a match is found, verify the patient's identity before using the
    existing record.
3.  If no match is found, create a new patient profile.
4.  Generate a unique patient number / UHID.
5.  Capture demographics and contact details.
6.  Capture emergency contact where required.
7.  Capture relevant allergies, medical alerts, and patient-reported
    history.
8.  Record consent and privacy preferences.
9.  Upload supporting documents where required.
10. Save the profile and record the creator and timestamp.

### Patient profile sections

-   Overview and demographics.
-   Contact and emergency details.
-   Appointments.
-   Encounters / consultations.
-   Medical history.
-   Allergies and alerts.
-   Medications and prescriptions.
-   Diagnoses and care plans.
-   Lab and imaging reports.
-   Procedures and referrals.
-   Billing and payment history.
-   Documents and consent.
-   Audit / activity history, subject to permission.

------------------------------------------------------------------------

## 6. Appointment Management Workflow

### Appointment creation

1.  Select or register the patient.
2.  Select branch, department, and speciality.
3.  Select practitioner or allow the clinic to assign one.
4.  Select service / appointment type.
5.  Select date and available slot.
6.  Capture appointment reason and patient-provided notes.
7.  Capture relevant booking questions and documents.
8.  Display fee and payment requirements.
9.  Confirm booking and create an appointment reference.
10. Send confirmation through the configured channel.

### Appointment validation

Before confirming, validate:

-   Practitioner schedule and availability.
-   Branch opening hours.
-   Slot duration and buffer rules.
-   Existing booking conflicts.
-   Practitioner leave and clinic holidays.
-   Service eligibility and required resources.
-   Booking limits and cancellation policy.

### Appointment statuses

  Status            Meaning
  ----------------- --------------------------------------------
  Draft             Booking started but not confirmed
  Booked            Appointment confirmed
  Confirmed         Patient or clinic has confirmed attendance
  Checked In        Patient has arrived
  Waiting           Patient is in the queue
  In Consultation   Practitioner has started the visit
  Completed         Visit has been completed
  Cancelled         Appointment cancelled
  No Show           Patient did not attend
  Rescheduled       Original booking moved to another slot

Store status history with actor, timestamp, and reason. Do not overwrite
history without trace.

### Calendar views

-   Day.
-   Week.
-   Month.
-   Agenda / list.
-   Practitioner calendar.
-   Department calendar.
-   Branch calendar.
-   Room / resource calendar where needed.

------------------------------------------------------------------------

## 7. Reception and Patient Queue Workflow

1.  Receptionist opens today's appointment list.
2.  Search by patient name, patient number, phone number, appointment
    reference, or practitioner.
3.  Verify the patient and appointment.
4.  Review booking details and patient-submitted information.
5.  Mark patient as checked in.
6.  Confirm payment or deposit requirements, if applicable.
7.  Add patient to the appropriate queue.
8.  Notify the relevant practitioner or clinical team.
9.  Update queue status when the patient is called.
10. Escalate delays, urgent concerns, or scheduling issues according to
    clinic policy.

### Receptionist appointment detail screen

Display, according to permissions:

-   Appointment reference and status.
-   Patient identity and contact information.
-   Branch, department, speciality, and practitioner.
-   Date, time, and expected duration.
-   Appointment type and reason.
-   Patient-provided symptoms / notes.
-   Booking questionnaire responses.
-   Uploaded booking documents.
-   Payment requirement and payment status.
-   Check-in and queue information.
-   Previous appointment summary where authorised.
-   Internal operational notes, clearly separated from clinical notes.

------------------------------------------------------------------------

## 8. Consultation and Clinical Workflow

1.  Practitioner opens the assigned patient from the queue or schedule.
2.  Verify patient identity.
3.  Review relevant medical history, allergies, medications, and prior
    encounters.
4.  Review vitals recorded by the nurse or assistant.
5.  Record presenting complaint and history.
6.  Complete the speciality-specific examination form.
7.  Record clinical findings.
8.  Add diagnosis using the clinic's configured terminology.
9.  Create a treatment / care plan.
10. Add prescription, test order, procedure, or referral if required.
11. Record follow-up instructions.
12. Save draft or sign and finalise the encounter.
13. Release appropriate documents to the patient.
14. Send the patient to billing or the next operational step.

### Encounter states

-   Draft.
-   In progress.
-   Pending review.
-   Signed / finalised.
-   Amended through an auditable addendum, where permitted.
-   Voided only through a controlled and audited process.

**Clinical integrity:** Signed records should not be silently
overwritten. Corrections must preserve the original record and identify
the author, reason, and time of the amendment.

------------------------------------------------------------------------

## 9. Speciality-Based Clinical Configuration

The platform must support speciality-specific forms without creating
separate hardcoded applications.

### Example speciality templates

  -----------------------------------------------------------------------
  Speciality                          Example configurable sections
  ----------------------------------- -----------------------------------
  General Medicine                    Presenting complaint, history,
                                      general examination

  Cardiology                          Cardiac history, cardiovascular
                                      examination, ECG references

  Dermatology                         Skin history, affected body area,
                                      lesion description, photographs

  Orthopaedics                        Pain location, joint examination,
                                      mobility, imaging references

  Dentistry                           Dental chart, tooth findings, oral
                                      examination, procedure plan

  Ophthalmology                       Visual acuity, eye examination,
                                      refraction findings

  Gynaecology                         Relevant menstrual, obstetric, and
                                      gynaecological history

  Paediatrics                         Growth measurements, developmental
                                      history, immunisation

  ENT                                 Ear, nose, throat examination and
                                      findings

  Neurology                           Neurological history and
                                      examination

  Physiotherapy                       Functional assessment, mobility,
                                      goals, session progress

  Psychiatry                          Relevant mental health assessment
                                      and care plan
  -----------------------------------------------------------------------

### Dynamic form builder

Authorised administrators should be able to configure:

-   Form name and speciality.
-   Sections and section ordering.
-   Field labels and descriptions.
-   Text, number, date, dropdown, checkbox, and radio fields.
-   Units and validation rules.
-   Required / optional status.
-   Conditional field visibility.
-   File, image, and report attachments.
-   Reusable templates and versions.
-   Access permissions.
-   Effective dates.

### Template governance

-   Keep a version history.
-   Do not change the meaning of historical records when a template is
    updated.
-   Record which template version was used for each encounter.
-   Require appropriate clinical review before publishing clinical
    templates.

------------------------------------------------------------------------

## 10. Diagnostics and Laboratory Workflow

``` mermaid
flowchart TD
    A[Practitioner creates test order] --> B[Order sent to diagnostic team]
    B --> C[Order accepted]
    C --> D[Sample / appointment scheduled]
    D --> E[Sample collected or procedure performed]
    E --> F[Result entered / report uploaded]
    F --> G[Verification if required]
    G --> H[Result released according to policy]
    H --> I[Practitioner notified]
    I --> J[Practitioner reviews result]
    J --> K[Care plan updated if needed]
```

Support:

-   Test catalogue and service pricing.
-   Test order priority.
-   Sample identifiers and status.
-   Collection details.
-   Result entry and attachments.
-   Reference ranges and units where appropriate.
-   Verification and release workflow.
-   Imaging report and image references.
-   Practitioner review status.
-   Patient access to released reports.

------------------------------------------------------------------------

## 11. Prescription and Pharmacy Workflow

### Prescription

1.  Practitioner selects medicines from the configured catalogue or
    enters an authorised custom item.
2.  Enter dose, route, frequency, duration, and instructions as
    applicable.
3.  Review allergies and relevant medication history.
4.  Save and sign the prescription.
5.  Provide the prescription to the patient.
6.  Send to pharmacy / dispensing workflow if the clinic operates a
    pharmacy.

### Pharmacy

1.  Receive prescription or dispensing request.
2.  Check medicine, stock, batch, and expiry.
3.  Record quantity dispensed and substitutions if permitted.
4.  Record partial fulfilment or unavailable items.
5.  Update stock ledger.
6.  Generate the dispensing record and applicable invoice.

The system should not automatically recommend medicines or make clinical
decisions. Clinical prescribing remains the responsibility of an
authorised practitioner.

------------------------------------------------------------------------

## 12. Billing, Payments, and Finance Workflow

### Patient billing

1.  Create charge items from consultation, services, procedures,
    diagnostics, or dispensing.
2.  Apply approved discounts and taxes.
3.  Generate an itemised invoice.
4.  Record full or partial payment.
5.  Support configured payment methods.
6.  Generate receipt.
7.  Track balance due.
8.  Process refunds or credit notes through authorised approval.
9.  Reconcile payment transactions.

### Financial record types

-   Invoice.
-   Receipt.
-   Payment.
-   Refund.
-   Credit note.
-   Discount.
-   Expense.
-   Supplier bill.
-   Practitioner payout / settlement, if applicable.
-   Tax record.

### Owner financial dashboard

-   Gross collections.
-   Net collections after refunds.
-   Outstanding receivables.
-   Revenue by speciality.
-   Revenue by practitioner.
-   Revenue by service.
-   Revenue by branch.
-   Expense categories.
-   Operating result.
-   Payment method breakdown.

Financial reports must clearly distinguish cash collected, invoiced
revenue, refunds, expenses, and accounting profit. Do not label
collections as profit.

------------------------------------------------------------------------

## 13. Staff, Teams, Working Hours, and Leave

### Staff lifecycle

1.  Owner or authorised admin creates staff profile.
2.  Assign role and permissions.
3.  Assign branch, department, and team.
4.  Assign practitioner relationship where applicable.
5.  Configure working days and hours.
6.  Activate account and provide secure onboarding.
7.  Review attendance, leave, and assigned responsibilities.
8.  Deactivate access when employment or assignment ends.

### Leave workflow

``` mermaid
flowchart TD
    A[Staff submits leave request] --> B[Manager / assigned approver reviews]
    B --> C{Decision}
    C -->|Approved| D[Leave calendar updated]
    C -->|Rejected| E[Reason recorded and staff notified]
    D --> F[Availability and appointment conflicts checked]
    F --> G[Appointments reassigned or handled]
```

Support leave types, balances if applicable, attachments, approval
levels, holidays, shift rules, and audit history.

------------------------------------------------------------------------

## 14. Clinic Owner Management Workflow

The owner portal should bring together operational, financial, and
organisational information.

### Owner dashboard

-   Clinic-wide patient and appointment metrics.
-   Practitioner and staff overview.
-   Department and speciality performance.
-   Branch comparison where applicable.
-   Revenue, expenses, refunds, and outstanding balances.
-   Pending approvals.
-   Operational alerts.
-   Recent activity and audit events.

### Owner management actions

-   Create and manage branches.
-   Activate or deactivate departments and specialities.
-   Assign practitioners and staff.
-   Configure services and pricing.
-   Define roles and permissions.
-   Review and approve expenses or refunds.
-   Review operational and financial reports.
-   Configure clinic-wide policies.
-   Review audit logs.
-   Export authorised reports.

### Owner approval workflow

For configurable approval types:

1.  Staff member submits request.
2.  System validates required fields and supporting documents.
3.  Request is routed to the configured approver.
4.  Approver reviews details and history.
5.  Approver approves, rejects, or requests clarification.
6.  System records decision, reason, actor, and timestamp.
7.  Relevant users are notified.

------------------------------------------------------------------------

## 15. Notifications and Communication

Support configurable notifications through in-app messages, email, SMS,
and WhatsApp where integrations and consent permit.

### Patient notifications

-   Booking confirmation.
-   Appointment reminder.
-   Reschedule or cancellation.
-   Payment receipt.
-   Report availability.
-   Follow-up reminder.

### Staff notifications

-   New appointment.
-   Patient checked in.
-   Queue update.
-   New diagnostic order.
-   Result available.
-   Leave decision.
-   Assigned task.
-   Approval request.

### Owner notifications

-   Pending approvals.
-   Significant operational issues.
-   Low-stock alerts.
-   Unusual account activity.
-   Daily / weekly performance summaries.
-   Branch-level alerts.

Store delivery status and avoid exposing sensitive clinical information
in notification previews.

------------------------------------------------------------------------

## 16. Reports and Analytics

### Patient reports

-   New registrations.
-   Returning patients.
-   Patient demographics, subject to lawful use.
-   Patient visit history.
-   Follow-up due list.

### Appointment reports

-   Booked, completed, cancelled, and no-show appointments.
-   Appointment lead time.
-   Waiting time.
-   Practitioner and speciality utilisation.

### Clinical and service reports

-   Consultation counts.
-   Service and procedure counts.
-   Diagnostic order status.
-   Follow-up completion.
-   Referral activity.

### Financial reports

-   Collections.
-   Invoices and outstanding balances.
-   Refunds and discounts.
-   Revenue by branch, speciality, practitioner, and service.
-   Expenses and operating results.

### Workforce reports

-   Staff attendance.
-   Leave.
-   Practitioner availability.
-   Assigned tasks and completion.

Reports should support date ranges, filters, export permissions, and
clear definitions of each metric.

------------------------------------------------------------------------

## 17. Role-Based Access and Security

Use role-based access control (RBAC) combined with branch, department,
and record-level restrictions where necessary.

### Permission dimensions

-   Module: patients, appointments, clinical records, finance,
    inventory, settings.
-   Action: view, create, update, delete, approve, export, sign,
    release.
-   Scope: own records, assigned patients, department, branch, or entire
    clinic.
-   Sensitivity: ordinary operational data versus sensitive clinical
    data.

### Essential safeguards

-   Secure authentication and session management.
-   Multi-factor authentication for privileged roles where possible.
-   Least-privilege access by default.
-   Encryption in transit and at rest.
-   Audit logs for access and changes to sensitive records.
-   Consent and privacy preference tracking.
-   Secure file storage and signed access links.
-   Backup, restore, and disaster recovery procedures.
-   Retention and deletion policies aligned with applicable law.
-   Session expiry and account deactivation.
-   No shared staff accounts.

The owner role must not bypass legal or clinical confidentiality
requirements. Emergency access, if implemented, must be narrowly
controlled, justified, and audited.

------------------------------------------------------------------------

## 18. Suggested Core Data Model

This is a conceptual starting point, not a final migration
specification.

### Organisation and access

-   tenants
-   clinics
-   branches
-   departments
-   specialities
-   users
-   roles
-   permissions
-   user_role_assignments
-   staff_profiles
-   teams
-   team_members
-   practitioner_profiles
-   practitioner_specialities
-   practitioner_branch_assignments
-   working_hours
-   leave_requests
-   holidays

### Patient and appointments

-   patients
-   patient_contacts
-   patient_identifiers
-   patient_consents
-   patient_documents
-   appointments
-   appointment_status_history
-   appointment_services
-   appointment_questionnaire_responses
-   queues
-   queue_events
-   rooms
-   resources

### Clinical records

-   encounters
-   encounter_notes
-   clinical_templates
-   clinical_template_versions
-   clinical_form_responses
-   observations
-   allergies
-   conditions
-   diagnoses
-   care_plans
-   prescriptions
-   prescription_items
-   procedures
-   referrals
-   clinical_documents

### Diagnostics and pharmacy

-   service_catalogue
-   diagnostic_orders
-   diagnostic_order_items
-   specimens
-   diagnostic_results
-   imaging_studies
-   medicines
-   medicine_batches
-   suppliers
-   purchase_orders
-   inventory_transactions
-   dispensing_records

### Finance

-   invoices
-   invoice_items
-   payments
-   payment_allocations
-   refunds
-   credit_notes
-   expenses
-   expense_categories
-   approvals
-   tax_configurations

### Platform operations

-   notifications
-   notification_deliveries
-   audit_logs
-   attachments
-   integration_settings
-   system_settings
-   report_exports

### Data modelling principles

-   Use tenant and branch scoping consistently where multi-tenancy is
    enabled.
-   Use stable internal IDs and human-readable reference numbers.
-   Keep clinical encounters separate from appointment records.
-   Store money using appropriate decimal precision and currency.
-   Preserve status history and financial transaction history.
-   Version clinical templates.
-   Define retention and deletion behaviour before production.
-   Avoid duplicating patient identity across modules.

------------------------------------------------------------------------

## 19. Recommended Application Navigation

### Clinic Owner

``` text
Dashboard
Patients
Appointments
Practitioners
Departments & Specialities
Branches
Staff & Teams
Working Hours & Leave
Services & Pricing
Clinical Overview
Diagnostics
Pharmacy & Inventory
Finance & Billing
Expenses & Approvals
Reports & Analytics
Notifications
Roles & Permissions
Audit Logs
Clinic Settings
```

### Clinic Admin

``` text
Dashboard
Patients
Appointments
Practitioners
Departments & Specialities
Staff & Teams
Working Hours & Leave
Services
Diagnostics
Pharmacy & Inventory (if assigned)
Billing (if assigned)
Reports
Notifications
Settings (permission-controlled)
```

### Receptionist

``` text
Dashboard
Calendar
Appointments
Patient Registration
Patient Directory
Waiting Queue
Invoices & Payments (if assigned)
Notifications
```

### Practitioner

``` text
Dashboard
My Calendar
Patient Queue
My Patients
Consultations
Clinical Templates
Prescriptions
Diagnostic Orders
Referrals
Follow-ups
Clinical Reports
```

Other portals should use similarly focused navigation based on their
responsibilities.

------------------------------------------------------------------------

## 20. Suggested Frontend and Backend Project Structure

The following is a suggested modular structure for a Nuxt.js frontend
and Laravel API backend.

### Frontend (Nuxt)

``` text
frontend/
├── app/
│   ├── assets/
│   ├── components/
│   │   ├── common/
│   │   ├── forms/
│   │   ├── tables/
│   │   ├── calendar/
│   │   ├── charts/
│   │   └── clinical/
│   ├── layouts/
│   │   ├── owner.vue
│   │   ├── admin.vue
│   │   ├── receptionist.vue
│   │   ├── practitioner.vue
│   │   ├── nurse.vue
│   │   ├── diagnostics.vue
│   │   ├── pharmacy.vue
│   │   ├── accounts.vue
│   │   └── patient.vue
│   ├── pages/
│   │   ├── owner/
│   │   ├── admin/
│   │   ├── receptionist/
│   │   ├── practitioner/
│   │   ├── nurse/
│   │   ├── diagnostics/
│   │   ├── pharmacy/
│   │   ├── accounts/
│   │   └── patient/
│   ├── composables/
│   ├── middleware/
│   ├── plugins/
│   ├── stores/
│   ├── types/
│   └── utils/
├── public/
├── tests/
├── nuxt.config.ts
└── package.json
```

### Backend (Laravel)

``` text
backend/
├── app/
│   ├── Actions/
│   ├── Console/
│   ├── Enums/
│   ├── Events/
│   ├── Exceptions/
│   ├── Http/
│   │   ├── Controllers/
│   │   │   └── Api/
│   │   │       └── V1/
│   │   │           ├── Owner/
│   │   │           ├── Admin/
│   │   │           ├── Receptionist/
│   │   │           ├── Practitioner/
│   │   │           ├── Nurse/
│   │   │           ├── Diagnostics/
│   │   │           ├── Pharmacy/
│   │   │           ├── Accounts/
│   │   │           └── Patient/
│   │   ├── Middleware/
│   │   ├── Requests/
│   │   └── Resources/
│   ├── Jobs/
│   ├── Listeners/
│   ├── Models/
│   ├── Policies/
│   ├── Services/
│   │   ├── Appointment/
│   │   ├── Patient/
│   │   ├── Clinical/
│   │   ├── Diagnostics/
│   │   ├── Pharmacy/
│   │   ├── Billing/
│   │   ├── Notifications/
│   │   └── Reporting/
│   └── Support/
├── database/
│   ├── factories/
│   ├── migrations/
│   └── seeders/
├── routes/
│   ├── api.php
│   └── api/
│       └── v1/
├── tests/
│   ├── Feature/
│   └── Unit/
├── config/
└── composer.json
```

Keep business rules in services / actions and enforce authorisation
through policies and middleware. Avoid relying only on frontend route
guards for security.

------------------------------------------------------------------------

## 21. Implementation Roadmap

Build the platform in controlled phases so core workflows are stable
before adding advanced modules.

### Phase 1 --- Foundation

-   Project setup and design system.
-   Authentication and password recovery.
-   Clinic, branch, department, and speciality setup.
-   User, role, and permission management.
-   Audit logging foundation.

**Exit criteria:** Users can securely sign in and see only the portals
and data allowed by their permissions.

### Phase 2 --- Patient and Appointment Management

-   Patient registration and profiles.
-   Patient search and duplicate checks.
-   Practitioner profiles and schedules.
-   Appointment booking and calendar.
-   Receptionist check-in and queue.
-   Notifications.

**Exit criteria:** A patient can be registered, booked, checked in,
queued, rescheduled, and cancelled with complete status history.

### Phase 3 --- Clinical Workflows

-   Practitioner portal.
-   Encounter management.
-   Vitals and observations.
-   Clinical templates and dynamic form builder.
-   Diagnosis and care plans.
-   Prescriptions and referrals.
-   Clinical document management.

**Exit criteria:** Practitioners can complete and sign
speciality-specific encounters without losing historical data.

### Phase 4 --- Billing and Finance

-   Service catalogue and pricing.
-   Invoices and receipts.
-   Payments and allocations.
-   Refunds and approvals.
-   Expenses.
-   Owner financial dashboard.

**Exit criteria:** Every financial transaction is traceable and
reconciles to the correct invoice or business event.

### Phase 5 --- Diagnostics and Inventory

-   Diagnostic orders and results.
-   Imaging and document uploads.
-   Pharmacy catalogue.
-   Suppliers and purchase orders.
-   Stock, batch, and expiry tracking.
-   Dispensing.

**Exit criteria:** Orders, results, dispensing, and inventory movements
can be tracked end to end.

### Phase 6 --- Owner Intelligence and Advanced Operations

-   Multi-branch dashboard.
-   Advanced reporting.
-   Approval workflows.
-   Staff attendance and leave.
-   Operational alerts.
-   Data export.
-   Backup and recovery controls.

**Exit criteria:** The owner can monitor the clinic's operational and
financial performance across permitted branches.

### Phase 7 --- Hardening and Launch

-   Security and privacy review.
-   Permission matrix testing.
-   Backup restoration testing.
-   Performance and load testing.
-   Accessibility and responsive UI testing.
-   User acceptance testing.
-   Staff onboarding and production deployment.

------------------------------------------------------------------------

## 22. Essential Acceptance Tests

Before release, verify at least the following:

1.  A receptionist cannot access clinical notes unless permission is
    explicitly granted.
2.  A practitioner cannot access another branch's patients unless
    assigned or authorised.
3.  A patient cannot view another patient's information.
4.  A practitioner can use the correct clinical template for their
    speciality.
5.  Updating a template does not alter previously signed encounters.
6.  Appointment status changes retain actor, timestamp, and reason.
7.  A cancelled appointment does not create a completed consultation.
8.  A payment cannot be allocated twice.
9.  A refund requires the configured permission and approval.
10. A signed prescription cannot be silently edited.
11. Diagnostic results are visible only to authorised users and released
    patients.
12. Inventory stock changes create traceable transactions.
13. Deactivated staff accounts lose access.
14. Owner reports respect branch and tenant boundaries.
15. Sensitive record access and exports are audited.
16. Backup restoration is successfully tested.

------------------------------------------------------------------------

## 23. Key Product Decisions to Finalise

Before database migrations and detailed screen implementation, confirm:

-   Whether the first release is for one clinic or multiple branches.
-   Whether the deployment is a single-clinic product or multi-tenant
    SaaS.
-   Which diagnostic and pharmacy workflows are in the first release.
-   Whether patient self-registration and online booking are included.
-   Which payment methods and notification providers are required.
-   Which clinical templates are supplied initially.
-   Whether insurance and claims are in scope.
-   Which country-specific privacy, medical-record, prescription, tax,
    and retention requirements apply.

------------------------------------------------------------------------

## 24. Final Product Principle

The platform should have:

**One shared patient record + one appointment and encounter lifecycle +
configurable speciality workflows + separate role-based portals +
centralised owner oversight.**

Do not build a different application for each speciality. Build a strong
common clinic platform and extend it through configurable forms, service
catalogues, practitioner assignments, and speciality-specific workflows.

This approach will make the system easier to maintain, safer to operate,
and expandable as new specialities, branches, and clinic services are
introduced.
