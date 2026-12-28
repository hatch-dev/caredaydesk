# Universal Multi-Speciality Clinic Management System

## Complete Low-Fidelity Wireframe Blueprint --- All Portals and Screens

**Version:** 1.0\
**Purpose:** Screen-by-screen low-fidelity wireframe specification for
design and implementation.\
**Product direction:** One shared clinic platform with role-specific
portals, configurable speciality workflows, and permission-controlled
access.

> These are structural wireframes, not final visual mockups. They define
> screen regions, controls, information hierarchy, actions, states, and
> navigation. Apply the shared design system before producing
> high-fidelity Figma designs.

------------------------------------------------------------------------

# 0. Wireframe Conventions

## 0.1 Layout symbols

-   `[Button]` --- primary or secondary action.
-   `[Input]` --- text, number, date, or other field.
-   `[Select]` --- dropdown / autocomplete.
-   `[Tab]` --- page section switcher.
-   `[Filter]` --- list or report filter.
-   `[Table]` --- data grid.
-   `[Modal]` --- confirmation or focused form.
-   `[Drawer]` --- contextual side panel.
-   `[Chart]` --- analytics visualisation.
-   `[Status]` --- labelled workflow status.
-   `*` --- required field.

## 0.2 Standard desktop shell

``` text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ [Clinic logo] Clinic name [Branch ▼]       [Global search................] [Help] [Bell] │
│                                                                          [User avatar ▼] │
├──────────────────────┬───────────────────────────────────────────────────────────────────┤
│ PORTAL SIDEBAR       │ Breadcrumb: Portal / Section / Current page                       │
│                      │                                                                   │
│ [Portal dashboard]   │ PAGE TITLE                                      [Primary action]  │
│ [Navigation item]    │ Short page description                                            │
│ [Navigation item]    │                                                                   │
│ [Navigation group]   │ [Tabs] [Date range] [Filters] [Search] [More actions]             │
│   [Sub-item]         │                                                                   │
│   [Sub-item]         │ ┌───────────────────────────────────────────────────────────────┐ │
│ [Navigation item]    │ │ Main content: cards, table, calendar, form, or detail panels  │ │
│                      │ │                                                               │ │
│                      │ └───────────────────────────────────────────────────────────────┘ │
│                      │                                                                   │
│ [Settings]           │ [Pagination / Save bar / contextual actions]                     │
│ [Collapse sidebar]   │                                                                   │
└──────────────────────┴───────────────────────────────────────────────────────────────────┘
```

## 0.3 Standard list page

``` text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Page title                                      [Import] [Export] [Add new]  │
│ Description / record count                                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ [Search........................] [Filter 1 ▼] [Filter 2 ▼] [Date ▼] [Reset] │
├──────────────────────────────────────────────────────────────────────────────┤
│ [Saved view ▼]                                       [Columns] [Sort]        │
├──────────────────────────────────────────────────────────────────────────────┤
│ □ | Primary field | Field 2 | Field 3 | Status | Updated | Actions           │
│ □ | Record        | ...     | ...     | Active | ...     | [View] [•••]      │
│ □ | Record        | ...     | ...     | Pending| ...     | [View] [•••]      │
│ □ | Record        | ...     | ...     | ...    | ...     | [View] [•••]      │
├──────────────────────────────────────────────────────────────────────────────┤
│ Showing 1–20 of N                         [Rows per page ▼] [‹] 1 2 3 [›]   │
└──────────────────────────────────────────────────────────────────────────────┘
```

## 0.4 Standard create / edit form

``` text
┌──────────────────────────────────────────────────────────────────────────────┐
│ [← Back] Create / Edit [record]                            [Save draft]      │
│ Step 1 of N / Section navigation                                             │
├──────────────────────────────────────────────────────────────────────────────┤
│ SECTION TITLE                                                                │
│ [Field label *                 ][Input.................................]      │
│ [Field label                   ][Select ▼..............................]      │
│ [Field label                   ][Input.................................]      │
│                                                                              │
│ SECTION TITLE                                                                │
│ [Field label                   ][Date picker...........................]      │
│ [Field label                   ][Textarea..............................]      │
│                                                                              │
│ [Validation / helper text / attachment area]                                 │
├──────────────────────────────────────────────────────────────────────────────┤
│ [Cancel] [Save draft]                             [Save / Continue]          │
└──────────────────────────────────────────────────────────────────────────────┘
```

## 0.5 Standard detail page

``` text
┌──────────────────────────────────────────────────────────────────────────────┐
│ [← Back] Record title #REF                 [Status] [Edit] [More actions ▼]  │
│ Subtitle / patient / branch / date                                           │
├──────────────────────────────────────────────────────────────────────────────┤
│ [Overview] [History] [Related records] [Documents] [Activity]                │
├────────────────────────────────────────────┬─────────────────────────────────┤
│ MAIN INFORMATION                           │ SIDE SUMMARY                    │
│                                            │                                 │
│ [Section card]                             │ [Key details card]              │
│ [Field] [Value]                            │ [Status / owner / dates]        │
│ [Field] [Value]                            │                                 │
│                                            │ [Quick actions]                 │
│ [Timeline / related data / notes]           │ [Related records]               │
└────────────────────────────────────────────┴─────────────────────────────────┘
```

## 0.6 Shared interaction rules

Every screen must define: - Loading and skeleton state. - Empty state
with a relevant next action. - No search results state. - Validation
errors. - Permission-denied state. - Network / server error state. -
Success feedback. - Unsaved-change warning. - Responsive layout. -
Keyboard focus and accessible labels.

Destructive actions must show consequences, request confirmation, and
record an audit event. Clinical signing, prescription issue, report
release, refunds, and record merges require stronger confirmation and
permission checks.

------------------------------------------------------------------------

# 1. Authentication and Shared Screens

## 1.1 Sign-in

``` text
┌──────────────────────────────────────────────────────────────────────┐
│ [Clinic / Product logo]                                              │
│                                                                      │
│                     Welcome back                                     │
│                     Sign in to your clinic workspace                 │
│                                                                      │
│                     [Clinic / organisation ID, if SaaS]              │
│                     [Email / username........................]       │
│                     [Password............................] [Show]    │
│                     [ ] Remember this device                         │
│                     [Sign in]                                        │
│                     [Forgot password?]                               │
│                                                                      │
│                     Need help? Contact clinic support                │
└──────────────────────────────────────────────────────────────────────┘
```

**Fields and behaviour** - Organisation / clinic identifier if
required. - Email or username. - Password. - Remember device subject to
security policy. - Forgot password. - Generic authentication error. -
Rate-limit / temporary lockout message. - MFA challenge if enabled. -
Redirect to the user's authorised portal.

## 1.2 Forgot and reset password

``` text
FORGOT PASSWORD
[Email / username........................]
[Send reset link]
[Back to sign in]

RESET PASSWORD
[New password...........................]
[Confirm new password...................]
[Password rules]
[Update password]
```

## 1.3 MFA verification

``` text
[Verify your identity]
[Code] [ ][ ][ ][ ][ ][ ]
[Verify]
[Resend code — countdown]
[Use recovery method]
```

## 1.4 First-time account activation

``` text
[Clinic invitation verified]
Clinic: [Clinic name]
Branch: [Branch]
Role: [Assigned role]
[Full name]
[Set password]
[Confirm password]
[Enable MFA, if required]
[Accept applicable policies]
[Activate account]
```

## 1.5 User profile and preferences

Sections: - Profile information. - Contact details. - Profile image. -
Password and MFA. - Language and time zone. - Notification
preferences. - Active sessions. - Sign out.

``` text
┌──────────────────────────────────────────────────────────────┐
│ My profile                                                   │
├───────────────────────┬──────────────────────────────────────┤
│ [Profile photo]       │ [Personal information]               │
│ [Change photo]        │ Name [...........................]    │
│                       │ Email [..........................]    │
│ [Profile]             │ Phone [..........................]    │
│ [Security]            │ Role [Read-only]                     │
│ [Preferences]         │ Branch [Read-only / assigned]        │
│ [Sessions]            │ [Save changes]                       │
└───────────────────────┴──────────────────────────────────────┘
```

## 1.6 Notification centre

``` text
┌──────────────────────────────────────────────────────────────────┐
│ Notifications                         [Mark all read] [Settings] │
│ [All] [Unread] [Appointments] [Tasks] [Approvals] [System]      │
├──────────────────────────────────────────────────────────────────┤
│ [Icon] New appointment assigned                    [Time]       │
│        Safe summary / reference                    [Open]       │
│ [Icon] Leave request requires review               [Time]       │
│        Staff / request reference                   [Open]       │
│ [Icon] Diagnostic result available                 [Time]       │
│        Restricted preview                          [Open]       │
└──────────────────────────────────────────────────────────────────┘
```

Do not show sensitive clinical content in notification previews.

## 1.7 Global search

``` text
[Search patients, appointments, practitioners, invoices...........]

Results:
PATIENTS
[Patient name] [Patient ID] [Safe identifier] [Open]

APPOINTMENTS
[Reference] [Date] [Status] [Open]

PRACTITIONERS
[Name] [Speciality] [Branch] [Open]
```

Search results must be permission-aware and must not reveal restricted
records.

------------------------------------------------------------------------

# 2. Clinic Owner Portal

## 2.1 Owner sidebar

``` text
OWNER WORKSPACE
[Dashboard]

CLINIC OPERATIONS
[Patients]
[Appointments]
[Practitioners]
[Departments & Specialities]
[Branches]
[Services & Pricing]

PEOPLE
[Staff & Teams]
[Working Hours]
[Leave & Attendance]

CLINICAL SERVICES
[Clinical Overview]
[Diagnostics]
[Pharmacy & Inventory]

FINANCE
[Finance Overview]
[Invoices & Payments]
[Expenses]
[Approvals]

INSIGHTS & CONTROL
[Reports & Analytics]
[Notifications]
[Roles & Permissions]
[Audit Logs]
[Clinic Settings]
```

Only show modules the owner is authorised to access. Clinical overview
is not equivalent to unrestricted access to every clinical note.

## 2.2 Owner dashboard

``` text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Owner Dashboard             [Branch: All ▼] [Date: Last 30 days ▼] [Export] │
├──────────────────────────────────────────────────────────────────────────────┤
│ [Patients] [New patients] [Appointments] [Completed visits]                 │
│ [Practitioners] [Staff] [Collections] [Outstanding balances]                │
├───────────────────────────────────────┬──────────────────────────────────────┤
│ Appointment trends                    │ Collections / refunds                │
│ [Line chart]                          │ [Bar / line chart]                   │
├───────────────────────────────────────┼──────────────────────────────────────┤
│ Revenue by speciality                 │ Appointment status                   │
│ [Horizontal bar chart]                │ [Donut / status list]                │
├───────────────────────────────────────┼──────────────────────────────────────┤
│ Practitioner utilisation              │ Branch comparison                    │
│ [Table / chart]                       │ [Chart / table]                      │
├───────────────────────────────────────┴──────────────────────────────────────┤
│ Pending approvals                     │ Operational alerts                   │
│ [Request] [Amount] [Review]           │ [Alert] [Date] [Open]                │
├──────────────────────────────────────────────────────────────────────────────┤
│ Recent activity                                                             │
│ [User] [Action] [Record reference] [Time] [View]                            │
└──────────────────────────────────────────────────────────────────────────────┘
```

**Dashboard interactions** - Every metric opens its underlying filtered
list. - Branch and date filters update applicable widgets. - Chart
tooltips define metrics. - Show last refreshed time. - Export follows
report permissions. - Empty widgets explain why data is unavailable. -
Separate collections, invoices, refunds, expenses, and operating result.

## 2.3 Owner patient directory

``` text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Patients                                            [Export] [Add patient]  │
│ [Search name / ID / phone........] [Branch ▼] [Status ▼] [Last visit ▼]     │
├──────────────────────────────────────────────────────────────────────────────┤
│ □ | Patient ID | Patient | Contact* | Registered | Last visit | Status | •••│
│ □ | UHID-001   | Name    | masked   | Date       | Date       | Active | View│
│ □ | UHID-002   | Name    | masked   | Date       | Date       | Active | View│
├──────────────────────────────────────────────────────────────────────────────┤
│ [Pagination]                                                                │
└──────────────────────────────────────────────────────────────────────────────┘
```

`*` Contact details must be masked or hidden where the role does not
need them.

## 2.4 Owner patient profile

``` text
┌──────────────────────────────────────────────────────────────────────────────┐
│ [Avatar] Patient name | UHID | [Status]                   [Edit if allowed] │
│ Contact / demographic summary / branch context                               │
├──────────────────────────────────────────────────────────────────────────────┤
│ [Overview] [Appointments] [Encounters] [History] [Prescriptions]             │
│ [Diagnostics] [Billing] [Documents & Consent] [Activity]                     │
├─────────────────────────────────────────────┬────────────────────────────────┤
│ OVERVIEW                                    │ PATIENT SUMMARY                │
│ [Recent visit card]                         │ [Demographics]                 │
│ [Upcoming appointment]                     │ [Contact, if permitted]        │
│ [Recent invoice]                            │ [Alerts, if permitted]         │
│ [Recent activity]                           │ [Quick links]                  │
└─────────────────────────────────────────────┴────────────────────────────────┘
```

Restricted clinical sections must show a permission message rather than
partial confidential content.

## 2.5 Branch list

``` text
[Branches]                                            [Add branch]
[Search........] [Status ▼]
┌────────────────────────────────────────────────────────────────────────────┐
│ Branch | Code | Location | Manager | Departments | Practitioners | Status  │
│ ...    | ...  | ...      | ...     | ...         | ...           | Active  │
└────────────────────────────────────────────────────────────────────────────┘
```

## 2.6 Create / edit branch

``` text
[Branch information]
Branch name* [........................]
Branch code* [........................]
Phone [...............................]
Email [...............................]
Address [.............................]
City [........] State [........] PIN [........]
[Map location, optional]

[Operations]
Time zone [▼]
Operating days [Mon Tue Wed Thu Fri Sat Sun]
Opening time [ ] Closing time [ ]
Holiday calendar [Select]
Branch manager [Search / select]
Status [Active / Inactive]

[Cancel] [Save branch]
```

## 2.7 Branch detail

``` text
[Branch name] [Active] [Edit] [More]
[Overview] [Departments] [Practitioners] [Staff] [Rooms]
[Working hours] [Services] [Reports]

Overview:
[Address card] [Manager card] [Operating hours]
[Appointment summary] [Practitioner summary] [Alerts]
```

## 2.8 Department list and detail

``` text
[Departments] [Add department]
[Search] [Branch ▼] [Status ▼]
[Department | Branches | Specialities | Head | Staff | Status | Actions]
```

Department detail tabs: - Overview. - Specialities. - Practitioners. -
Services. - Schedule. - Reports.

## 2.9 Speciality list and configuration

``` text
[Specialities] [Add speciality]
[Search] [Department ▼] [Branch ▼] [Status ▼]
[Name | Department | Practitioners | Templates | Services | Status | Actions]
```

Create / edit:

``` text
Speciality name* [........................]
Department* [Select ▼]
Description [Textarea]
Branches [Multi-select]
Default appointment duration [Number + unit]
Default appointment type [Select]
Associated clinical templates [Multi-select]
Associated services [Multi-select]
[Active] [Save]
```

## 2.10 Practitioner list

``` text
[Practitioners] [Invite / Add practitioner]
[Search] [Speciality ▼] [Department ▼] [Branch ▼] [Availability ▼]
[Name | Professional ID | Speciality | Branch | Fee | Availability | Status]
```

## 2.11 Practitioner profile

``` text
[Photo] Practitioner name [Status] [Edit]
[Profile] [Specialities] [Branches] [Services & fees]
[Schedule] [Leave] [Appointments] [Performance] [Documents]

[Profile summary]
[Professional details]
[Assigned branches / departments]
[Upcoming schedule]
[Recent appointment metrics]
```

## 2.12 Create / edit practitioner

Sections: 1. Personal information. 2. Contact information. 3.
Professional registration and qualifications. 4. Specialities and
departments. 5. Branch assignment. 6. Services and fees. 7. Schedule and
appointment duration. 8. Documents. 9. Login account and role. 10.
Review and save.

## 2.13 Staff list and profile

``` text
[Staff] [Add staff]
[Search] [Role ▼] [Team ▼] [Branch ▼] [Status ▼]
[Employee ID | Name | Role | Team | Branch | Manager | Status]
```

Profile tabs: - Personal. - Employment. - Access and permissions. -
Team. - Schedule. - Leave. - Attendance. - Activity.

## 2.14 Teams

``` text
[Teams] [Create team]
[Team name | Lead | Members | Branch | Department | Status]
```

Team detail: - Team information. - Team lead. - Member list. -
Practitioner assignments. - Responsibilities. - Schedule. - Activity.

## 2.15 Owner finance overview

``` text
Finance Overview       [Branch ▼] [Date range ▼] [Export]
[Invoiced] [Collected] [Refunds] [Outstanding] [Expenses]
[Revenue trend chart                    ]
[Revenue by speciality] [Revenue by branch]
[Payment method distribution]
[Expense categories]
[Recent transactions]
[Pending finance approvals]
```

## 2.16 Expenses list and detail

``` text
[Expenses] [Add expense]
[Search] [Category ▼] [Branch ▼] [Status ▼] [Date ▼]
[Expense ID | Category | Vendor | Branch | Amount | Submitted by | Status]
```

Expense detail: - Request information. - Vendor and category. - Amount,
tax, and currency. - Branch. - Description. - Supporting documents. -
Approval history. - \[Approve\] \[Reject\] \[Request clarification\].

## 2.17 Approval inbox

``` text
[Approvals] [All] [Pending] [Approved] [Rejected]
[Type ▼] [Branch ▼] [Date ▼]
[Request ID | Type | Requested by | Amount | Submitted | Status | Review]
```

Approval detail:

``` text
Request summary
Requested by / branch / date
Amount and supporting information
Attached documents
Previous comments and decisions
[Comment]
[Approve] [Reject] [Request clarification]
```

Require a reason for rejection and log every decision.

## 2.18 Owner reports

``` text
[Reports & Analytics]
[Patients] [Appointments] [Practitioners] [Departments]
[Finance] [Expenses] [Inventory] [Staff]

Report configuration:
Report [Select ▼]
Date range [From] [To]
Branch [Multi-select]
Speciality [Multi-select]
Practitioner [Multi-select]
Group by [Select]
[Generate report]

[Metric summary]
[Chart]
[Detailed table]
[Export CSV / PDF, if authorised]
```

## 2.19 Roles and permissions

``` text
[Roles] [Create role]
[Role | Description | Users | Scope | Updated | Actions]
```

Permission editor:

``` text
Role name [....................]
Scope [Clinic / Branch / Department]

MODULE                  VIEW CREATE UPDATE DELETE APPROVE EXPORT
Patients                 [ ]   [ ]    [ ]    [ ]    [ ]     [ ]
Appointments             [ ]   [ ]    [ ]    [ ]    [ ]     [ ]
Clinical records         [ ]   [ ]    [ ]    [ ]    [ ]     [ ]
Finance                  [ ]   [ ]    [ ]    [ ]    [ ]     [ ]
Inventory                [ ]   [ ]    [ ]    [ ]    [ ]     [ ]

Sensitive clinical access [ ]
Branch scope [Multi-select]
[Save role]
```

Prevent privilege escalation. A user cannot grant permissions beyond
their own authority.

## 2.20 Audit logs

``` text
[Audit logs]
[Date range] [User ▼] [Module ▼] [Action ▼] [Branch ▼] [Record ID]
[Timestamp | User | Action | Module | Record | Branch | Result | View]
```

Audit detail: - Actor. - Action. - Record reference. - Timestamp. -
Previous / new values where appropriate. - Reason. - Session / source
details where appropriate.

## 2.21 Clinic settings

Tabs: - Clinic profile and branding. - Branch settings. - Working hours
and holidays. - Appointment policies. - Cancellation policies. - Service
and pricing settings. - Tax and invoice settings. - Notifications and
communication. - Document templates. - Integrations. - Security and
privacy. - Data retention and backup settings.

Each setting screen:

``` text
[Setting group title]
[Field label] [Control]
[Help text]
[Field label] [Control]
[Help text]
[Reset to default, if available]
[Save changes]
```

------------------------------------------------------------------------

# 3. Clinic Admin Portal

## 3.1 Admin sidebar

``` text
[Dashboard]
[Patients]
[Appointments]
[Practitioners]
[Departments & Specialities]
[Staff & Teams]
[Services]
[Working Hours & Leave]
[Diagnostics, if assigned]
[Pharmacy & Inventory, if assigned]
[Billing, if assigned]
[Reports]
[Notifications]
[Settings, if assigned]
```

## 3.2 Admin dashboard

``` text
[Admin Dashboard] [Branch ▼] [Today ▼]
[Today's appointments] [Checked in] [Waiting] [Completed]
[Practitioners available] [Staff on leave] [Pending tasks]
┌──────────────────────────────┬────────────────────────────────┐
│ Today's appointment timeline │ Waiting queue                  │
│ [Time / patient / doctor]    │ [Patient / wait / status]      │
├──────────────────────────────┼────────────────────────────────┤
│ Practitioner availability    │ Alerts and tasks               │
│ [List / status]              │ [Task / due / action]           │
└──────────────────────────────┴────────────────────────────────┘
[Recent operational activity]
```

## 3.3 Admin appointment management

``` text
[Appointments] [Calendar] [List] [Create appointment]
[Branch] [Department] [Speciality] [Practitioner] [Status] [Date]
[Calendar grid or appointment table]
[Select appointment → detail drawer]
```

Detail drawer: - Patient and booking summary. - Practitioner and
service. - Slot and status. - Payment indicator. - \[Open full detail\]
\[Reschedule\] \[Cancel\] \[Check in\], according to permission.

## 3.4 Service catalogue

``` text
[Services] [Add service]
[Search] [Department] [Speciality] [Branch] [Status]
[Code | Service | Speciality | Duration | Price | Tax | Branch | Status]
```

Service form: - Name and code. - Description. - Department and
speciality. - Duration. - Price and tax. - Required room / resource. -
Branch availability. - Booking rules. - Status.

## 3.5 Admin configuration

``` text
[Clinic configuration]
[Clinic profile]
[Branches]
[Departments and specialities]
[Appointment settings]
[Working hours and holidays]
[Services and fees]
[Notifications]
[Invoice templates]
[Integrations]
[Security settings]
```

Each section must show only settings the admin can manage.

------------------------------------------------------------------------

# 4. Receptionist Portal

## 4.1 Receptionist sidebar

``` text
[Dashboard]
[Calendar]
[Appointments]
[Register patient]
[Patient directory]
[Waiting queue]
[Invoices & payments, if assigned]
[Notifications]
```

## 4.2 Receptionist dashboard

``` text
[Reception Dashboard] [Branch ▼] [Today]
[Bookings] [Checked in] [Waiting] [Completed] [Cancelled / no-show]
┌────────────────────────────────────────┬───────────────────────────────┐
│ TODAY'S APPOINTMENTS                   │ LIVE WAITING QUEUE            │
│ [Time] [Patient] [Practitioner]        │ [Queue] [Patient] [Wait]      │
│ [Status] [Open]                        │ [Status] [Call / Open]        │
├────────────────────────────────────────┼───────────────────────────────┤
│ PRACTITIONER AVAILABILITY              │ QUICK ACTIONS                 │
│ [Practitioner] [Available / Busy]      │ [Register patient]            │
│ [Next available slot]                 │ [Book appointment]             │
│                                        │ [Walk-in]                     │
└────────────────────────────────────────┴───────────────────────────────┘
[Recent activity]
```

## 4.3 Patient registration

``` text
[Register patient]                         [Save draft]
STEP 1 — IDENTITY
[Search existing patient........................] [Search]
[Full name*] [Date of birth*] [Gender]
[Photo upload, optional]

STEP 2 — CONTACT
[Mobile*] [Email]
[Address] [City] [State] [Postal code]

STEP 3 — EMERGENCY CONTACT
[Name] [Relationship] [Phone]

STEP 4 — BOOKING / PATIENT-PROVIDED INFORMATION
[Reason for visit]
[Patient notes]
[Relevant booking questionnaire fields]

STEP 5 — CONSENT AND DOCUMENTS
[Consent acknowledgement]
[Privacy notice]
[Upload documents]

[Cancel] [Save patient] [Save and book appointment]
```

Identity matching must be checked before creating a new patient record.

## 4.4 Patient directory

``` text
[Patient directory] [Register patient]
[Search patient ID / name / phone] [Branch] [Registration date]
[Patient ID | Name | Contact | Last visit | Next appointment | Actions]
```

## 4.5 Appointment calendar

``` text
[Appointments] [Day] [Week] [Month] [Agenda]       [Book appointment]
[Branch ▼] [Department ▼] [Speciality ▼] [Practitioner ▼] [Status ▼]

┌──────────────┬─────────────────────────────────────────────────────┐
│ Practitioner │ 09:00     10:00     11:00     12:00     13:00       │
│ Dr A         │ [Patient] [Patient] [Available] [Booked]            │
│ Dr B         │ [Booked]  [Available] [Patient]                      │
│ Dr C         │ [Available] [Patient] [Patient]                      │
└──────────────┴─────────────────────────────────────────────────────┘
[Selected appointment side drawer]
```

## 4.6 Book appointment --- step 1: patient

``` text
[Book appointment]  Step 1 of 7
Find patient [Search name / ID / phone]
[Search results]
[Select patient]
[+ Register new patient]
[Continue]
```

## 4.7 Book appointment --- step 2: speciality and department

``` text
[Department ▼]
[Speciality cards / list]
[Speciality description]
[Continue]
```

## 4.8 Book appointment --- step 3: practitioner

``` text
[Practitioner search]
[Available practitioners]
[Photo] Name | Speciality | Branch | Next available | Fee
[Select practitioner]
[First available practitioner, if clinic policy permits]
```

## 4.9 Book appointment --- step 4: service

``` text
[Service ▼]
[Appointment type ▼]
[Expected duration]
[Consultation fee]
[Continue]
```

## 4.10 Book appointment --- step 5: date and time

``` text
[Month / week calendar]
[Available date]
[Available time slots]
[Selected slot summary]
[Continue]
```

## 4.11 Book appointment --- step 6: booking information

``` text
[Reason for appointment*]
[Patient-provided notes]
[Booking questionnaire fields]
[Upload relevant documents]
[Preferred communication method]
[Continue]
```

## 4.12 Book appointment --- step 7: review and confirm

``` text
PATIENT
[Name] [Patient ID]

APPOINTMENT
[Branch] [Department] [Speciality]
[Practitioner] [Service]
[Date] [Time] [Duration]

BOOKING INFORMATION
[Reason] [Notes] [Documents]

PAYMENT
[Fee] [Deposit required] [Payment status]
[Cancellation policy]

[Back] [Confirm booking]
```

## 4.13 Appointment detail

``` text
[Appointment #REF] [Status]                  [Edit] [More]
[Patient name] [Patient ID] [Contact]
[Date / time] [Branch] [Department] [Speciality]
[Practitioner] [Service] [Duration]

TABS
[Booking details] [Payment] [Status history] [Documents]

BOOKING DETAILS
[Reason for visit]
[Patient-submitted notes]
[Questionnaire responses]
[Uploaded files]

PAYMENT SUMMARY
[Fee] [Paid] [Balance] [Payment method]

STATUS TIMELINE
[Booked] → [Confirmed] → [Checked in] → [Waiting] → [Completed]

ACTIONS
[Check in] [Reschedule] [Cancel] [Mark no-show]
[Collect payment] [Print / send confirmation]
```

Reception must not see restricted practitioner notes.

## 4.14 Check-in

``` text
[Check in patient]
[Patient identity and appointment]
[Verify patient details]
[Arrival time]
[Payment / deposit status]
[Special assistance note, if relevant]
[Add to practitioner queue]
[Confirm check-in]
```

## 4.15 Waiting queue

``` text
[Waiting queue] [Branch] [Practitioner] [Status] [Refresh]
[Queue # | Patient | Appointment | Check-in | Wait time | Status | Actions]
[01 | Patient A | 09:00 | 09:02 | 12 min | Waiting | Call]
[02 | Patient B | 09:15 | 09:10 | 4 min | Waiting | Call]

Actions:
[Call patient]
[Mark called]
[Return to waiting, with reason]
[Transfer queue, if authorised]
```

## 4.16 Walk-in

``` text
[New walk-in]
[Find / register patient]
[Select department]
[Select speciality]
[Select practitioner / next available]
[Visit reason]
[Service and fee]
[Payment / deposit]
[Create walk-in]
[Check in and add to queue]
```

## 4.17 Reception payment

``` text
[Collect payment]
[Patient / invoice reference]
[Invoice total]
[Previously paid]
[Balance due]
[Amount received]
[Payment method ▼]
[Transaction reference]
[Payment date]
[Record payment]
[Print / send receipt]
```

------------------------------------------------------------------------

# 5. Practitioner Portal

## 5.1 Practitioner sidebar

``` text
[Dashboard]
[My calendar]
[Patient queue]
[My patients]
[Consultations]
[Clinical templates, if authorised]
[Prescriptions]
[Diagnostic orders]
[Referrals]
[Follow-ups]
[Clinical reports]
```

## 5.2 Practitioner dashboard

``` text
[Practitioner Dashboard] [Branch ▼] [Today]
[Appointments] [Waiting] [In consultation] [Completed] [Follow-ups due]
┌─────────────────────────────────────┬──────────────────────────────────┐
│ MY SCHEDULE                         │ PATIENT QUEUE                    │
│ [Time] [Patient] [Status]           │ [Queue] [Patient] [Wait]         │
│ [Open appointment]                  │ [Start consultation]              │
├─────────────────────────────────────┼──────────────────────────────────┤
│ PENDING ITEMS                       │ RECENT PATIENTS                  │
│ [Diagnostic result]                 │ [Patient] [Last visit]            │
│ [Draft encounter]                   │ [Open profile]                   │
│ [Follow-up reminder]                │                                  │
└─────────────────────────────────────┴──────────────────────────────────┘
```

## 5.3 Practitioner calendar

``` text
[My calendar] [Day] [Week] [Month] [Agenda]
[Branch ▼] [Status ▼] [Appointment type ▼]
[Calendar grid]
[Appointment card: time / patient / service / status]
[Click card → appointment detail]
[Availability block / leave indicator]
```

## 5.4 Practitioner queue

``` text
[Patient queue] [Branch ▼] [Date ▼]
[Queue | Patient | Appointment | Check-in | Wait | Alerts | Action]
[01 | Patient A | 09:00 | 09:03 | 10m | Allergy alert | Open]
[02 | Patient B | 09:15 | 09:17 | 5m  | —             | Open]
[Start consultation]
```

## 5.5 Practitioner patient profile

``` text
[Patient name] [UHID] [Age / DOB] [Clinical alerts]
[Allergies] [Current medication] [Identity verified]

[Overview] [Medical history] [Encounters] [Medications]
[Diagnostics] [Documents] [Care plans]

MAIN
[Patient summary]
[Relevant conditions]
[Recent observations]
[Recent results]
[Previous visit summaries]

SIDE
[Upcoming appointment]
[Current encounter]
[Quick clinical actions]
```

## 5.6 Consultation workspace

``` text
┌────────────────────────────────────────────────────────────────────────────────────┐
│ PATIENT: Name | UHID | DOB / Age | Allergies | Current medications | Save status  │
├──────────────────────────────┬─────────────────────────────────────────────────────┤
│ PATIENT CONTEXT              │ CURRENT ENCOUNTER                                   │
│                              │                                                     │
│ [Medical history]            │ [1. Presenting complaint]                           │
│ [Allergies]                  │ [Textarea......................................]    │
│ [Current medications]        │                                                     │
│ [Previous encounters]        │ [2. History of present illness]                     │
│ [Recent diagnostic results]  │ [Textarea......................................]    │
│ [Relevant alerts]            │                                                     │
│                              │ [3. Vitals and observations]                        │
│                              │ [BP] [Pulse] [Temp] [SpO2] [Height] [Weight]        │
│                              │                                                     │
│                              │ [4. Speciality examination]                         │
│                              │ [Dynamic template fields.......................]    │
│                              │                                                     │
│                              │ [5. Findings and diagnosis]                         │
│                              │ [Diagnosis search] [Add diagnosis]                  │
│                              │                                                     │
│                              │ [6. Treatment / care plan]                          │
│                              │ [Textarea......................................]    │
│                              │                                                     │
│                              │ [7. Prescription] [Add medicine]                    │
│                              │ [8. Diagnostic order] [Add test]                    │
│                              │ [9. Procedure / referral]                           │
│                              │ [10. Follow-up and patient instructions]            │
├──────────────────────────────┴─────────────────────────────────────────────────────┤
│ [Save draft] [Preview summary]                 [Sign and finalise encounter]       │
└────────────────────────────────────────────────────────────────────────────────────┘
```

**Required behaviour** - Show autosave state and last saved time. - Warn
about unsaved changes. - Validate required fields. - Display relevant
allergy warnings. - Keep template version associated with the
encounter. - Require confirmation before signing. - Do not silently edit
signed content. - Corrections use a permitted, auditable addendum.

## 5.7 Clinical template selector

``` text
[Select clinical template]
[Speciality ▼] [Template ▼] [Version]
[Template description]
[Preview]
[Use template]
```

## 5.8 Clinical form builder

``` text
┌──────────────────────────────┬────────────────────────────────────────────┐
│ FORM STRUCTURE               │ FIELD CONFIGURATION                        │
│ [Add section]                │ Field label* [........................]    │
│ [Section 1]                  │ Field type [Text ▼]                        │
│   [Field A]                  │ Help text [...........................]    │
│   [Field B]                  │ Required [ ]                               │
│ [Section 2]                  │ Units [...............................]    │
│   [Field C]                  │ Validation [..........................]    │
│                              │ Conditional visibility [Configure]        │
│ [Drag to reorder]            │ [Delete field] [Save field]                │
├──────────────────────────────┴────────────────────────────────────────────┤
│ [Preview desktop] [Preview tablet] [Save draft] [Submit for review]       │
└───────────────────────────────────────────────────────────────────────────┘
```

Template publication: - Version number. - Effective date. - Reviewer. -
Approval status. - Change summary. - Publish action.

## 5.9 Diagnosis screen

``` text
[Add diagnosis]
[Search diagnosis catalogue................]
[Primary / secondary]
[Selected diagnosis list]
[Clinical note]
[Save diagnosis]
```

## 5.10 Prescription screen

``` text
[New prescription] [Patient] [Encounter]
[Search medicine........................] [Add]
┌──────────────────────────────────────────────────────────────────────────┐
│ Medicine | Strength | Dose | Route | Frequency | Duration | Quantity    │
│ [Select]  | [Input]  | ...  | ...   | ...       | ...      | ...         │
└──────────────────────────────────────────────────────────────────────────┘
[Instructions]
[Relevant allergy / medication warnings]
[Save draft] [Preview] [Sign and issue]
```

## 5.11 Diagnostic order screen

``` text
[New diagnostic order]
[Search test / imaging........................]
[Selected tests]
[Clinical indication]
[Priority, according to policy]
[Instructions]
[Branch / diagnostic location]
[Review charges, if permitted]
[Submit order]
```

## 5.12 Referral screen

``` text
[New referral]
[Referral speciality]
[Practitioner / facility]
[Reason]
[Clinical summary to share]
[Attachments]
[Urgency / timing, according to policy]
[Create referral]
```

## 5.13 Follow-up screen

``` text
[Follow-up required?]
[Recommended date / interval]
[Reason]
[Preferred practitioner]
[Branch]
[Instructions]
[Create appointment] [Send recommendation to reception]
```

------------------------------------------------------------------------

# 6. Nurse / Clinical Assistant Portal

## 6.1 Nurse sidebar

``` text
[Dashboard]
[Assigned patients]
[Vitals]
[Clinical tasks]
[Completed tasks]
[Notifications]
```

## 6.2 Nurse dashboard

``` text
[Nursing Dashboard] [Branch ▼] [Today]
[Assigned patients] [Awaiting vitals] [Active tasks] [Completed]
┌──────────────────────────────────────┬───────────────────────────────────┐
│ PATIENTS AWAITING PREPARATION        │ MY TASKS                          │
│ [Patient] [Practitioner] [Open]      │ [Task] [Due] [Status]             │
├──────────────────────────────────────┼───────────────────────────────────┤
│ ALERTS / ESCALATIONS                 │ RECENTLY COMPLETED                │
│ [Patient / safe alert / action]      │ [Task / patient / time]           │
└──────────────────────────────────────┴───────────────────────────────────┘
```

## 6.3 Assigned patient list

``` text
[Assigned patients]
[Branch] [Practitioner] [Task status]
[Patient | Appointment | Practitioner | Task | Due | Status | Open]
```

## 6.4 Vitals recording

``` text
[Record observations]
PATIENT BANNER: [Name] [UHID] [Appointment] [Relevant alert]

[Blood pressure] [Systolic] [Diastolic] [mmHg]
[Pulse] [bpm]
[Temperature] [°C / °F]
[Respiratory rate] [breaths/min]
[Oxygen saturation] [%]
[Height] [cm]
[Weight] [kg]
[Pain score] [Configured scale]
[Blood glucose, if required] [Unit]

[Measurement time]
[Notes]
[Recorded by]
[Save observations] [Notify practitioner]
```

Use units, validation, and configurable escalation thresholds. Do not
imply that the software or nurse is making an independent diagnosis.

## 6.5 Nursing task detail

``` text
[Task title] [Status]
[Patient] [Practitioner] [Due time]
[Instructions]
[Checklist]
[Notes]
[Escalate to practitioner]
[Mark in progress] [Complete task]
```

------------------------------------------------------------------------

# 7. Laboratory and Diagnostics Portal

## 7.1 Diagnostics sidebar

``` text
[Dashboard]
[Diagnostic orders]
[Sample collection]
[In progress]
[Results entry]
[Verification]
[Released reports]
[Catalogue]
```

## 7.2 Diagnostics dashboard

``` text
[Diagnostics Dashboard] [Branch ▼] [Today]
[New orders] [Awaiting collection] [In progress]
[Pending results] [Awaiting verification] [Completed]
[Orders by status chart]
[Priority queue]
[Recent results]
```

## 7.3 Diagnostic order list

``` text
[Diagnostic orders]
[Search order / patient] [Test type] [Practitioner] [Priority] [Status] [Date]
[Order ref | Patient | Test | Ordered by | Date | Priority | Status | Open]
```

## 7.4 Diagnostic order detail

``` text
[Order #REF] [Status]
[PATIENT] [UHID] [Ordering practitioner]
[Encounter reference]
[Ordered tests]
[Clinical indication]
[Collection instructions]
[Assigned technician]
[Status timeline]
[Attachments]
[Accept order] [Schedule collection] [Reject with reason]
```

## 7.5 Sample collection

``` text
[Collect sample]
[Order reference]
[Patient identity]
[Test / specimen type]
[Sample ID / barcode]
[Collection date and time]
[Collected by]
[Collection site / notes]
[Accept sample] [Reject sample with reason]
```

## 7.6 Result entry

``` text
[Result entry] [Order reference]
[Patient / test / specimen]
┌──────────────────────────────────────────────────────────────────────┐
│ Test | Result | Unit | Reference range | Flag / note                 │
│ ...  | [....] | [...]| [.............] | [........]                  │
└──────────────────────────────────────────────────────────────────────┘
[Upload report / image]
[Technician notes]
[Save draft]
[Submit for verification]
```

## 7.7 Result verification and release

``` text
[Result awaiting verification]
[Patient / order / test]
[Result values and units]
[Uploaded report preview]
[Previous versions / amendment history]
[Verify] [Return for correction]
[Release to practitioner]
[Release to patient, if permitted]
```

------------------------------------------------------------------------

# 8. Pharmacy and Inventory Portal

## 8.1 Pharmacy sidebar

``` text
[Dashboard]
[Prescriptions]
[Dispensing]
[Medicine catalogue]
[Inventory]
[Batches and expiry]
[Suppliers]
[Purchase orders]
[Stock adjustments]
[Reports]
```

## 8.2 Pharmacy dashboard

``` text
[Pharmacy Dashboard] [Branch ▼]
[Pending prescriptions] [Dispensing] [Low stock] [Near expiry] [Expired]
[Prescription queue]
[Low-stock list]
[Expiry alerts]
[Recent stock movements]
```

## 8.3 Prescription queue

``` text
[Prescriptions]
[Search patient / prescription] [Status] [Date]
[Prescription ref | Patient | Practitioner | Date | Items | Status | Open]
```

## 8.4 Dispensing detail

``` text
[Prescription #REF] [Patient]
[Prescriber] [Encounter] [Issue date]
[Medicine | Prescribed quantity | Available stock | Batch | Dispense qty]
[Substitution / partial fulfilment reason, if permitted]
[Dispensing notes]
[Calculate charges, if applicable]
[Confirm dispensing]
```

## 8.5 Medicine catalogue

``` text
[Medicine catalogue] [Add medicine]
[Search] [Category] [Form] [Status]
[Name | Strength | Form | Category | Stock | Reorder level | Status]
```

Medicine form: - Name and generic name, where used. - Strength. - Dosage
form. - Unit. - Category. - Manufacturer. - Storage details. - Reorder
level. - Active status.

## 8.6 Inventory list

``` text
[Inventory]
[Search] [Branch] [Category] [Stock status] [Expiry]
[Item | Batch | Expiry | Available qty | Location | Status | Actions]
```

## 8.7 Supplier list and detail

``` text
[Suppliers] [Add supplier]
[Name | Contact | Email | Products | Outstanding | Status]
```

Supplier detail: - Contact information. - Address and tax details, if
applicable. - Products. - Purchase orders. - Bills. - Payment history. -
Documents.

## 8.8 Purchase order

``` text
[Create purchase order]
[Supplier]
[Branch / stock location]
[Item search]
[Item | Batch / expected batch | Quantity | Unit cost | Tax | Total]
[Expected delivery]
[Notes / attachment]
[Save draft] [Submit for approval] [Issue purchase order]
```

## 8.9 Goods received

``` text
[Purchase order reference]
[Received item | Ordered qty | Received qty | Batch | Expiry]
[Discrepancy reason]
[Upload delivery note]
[Confirm goods received]
```

## 8.10 Stock adjustment

``` text
[Stock adjustment]
[Item] [Batch] [Location]
[Adjustment type]
[Quantity]
[Reason]
[Supporting document]
[Submit for approval / Confirm]
```

------------------------------------------------------------------------

# 9. Accountant / Finance Portal

## 9.1 Finance sidebar

``` text
[Dashboard]
[Invoices]
[Payments]
[Refunds / credit notes]
[Outstanding balances]
[Expenses]
[Reconciliation]
[Financial reports]
```

## 9.2 Finance dashboard

``` text
[Finance Dashboard] [Branch ▼] [Date range ▼]
[Invoiced] [Collected] [Outstanding] [Refunds]
[Daily collection chart]
[Payment method breakdown]
[Outstanding invoice list]
[Recent transactions]
[Reconciliation alerts]
```

## 9.3 Invoice list

``` text
[Invoices] [Create invoice, if permitted]
[Search invoice / patient] [Branch] [Status] [Date]
[Invoice | Patient | Date | Total | Paid | Balance | Status | Actions]
```

## 9.4 Invoice detail

``` text
[Invoice #REF] [Status] [Print] [Send]
[Patient and visit reference]
[Item | Qty | Unit price | Discount | Tax | Total]
[Subtotal]
[Discount]
[Tax]
[Grand total]
[Payments and allocations]
[Balance due]
[Transaction timeline]
[Record payment] [Request adjustment] [Refund, if permitted]
```

## 9.5 Record payment

``` text
[Record payment]
[Invoice reference]
[Amount due]
[Amount received]
[Payment method ▼]
[Transaction reference]
[Payment date]
[Received by]
[Notes]
[Confirm payment]
```

## 9.6 Refund / credit note

``` text
[Refund request]
[Original invoice / payment]
[Refundable amount]
[Requested refund amount]
[Reason]
[Supporting documents]
[Submit for approval]
```

Approved refund screen: - Original transaction. - Approval reference. -
Refund method. - Provider reference. - Completion status.

## 9.7 Expense list and form

``` text
[Expenses] [Add expense]
[Search] [Category] [Branch] [Status] [Date]
[Expense ref | Vendor | Category | Amount | Date | Status | Open]
```

Expense form: - Vendor. - Expense category. - Branch. - Amount and
currency. - Tax, if applicable. - Expense date. - Description. -
Attachment. - Submit for approval.

## 9.8 Reconciliation

``` text
[Reconciliation]
[Payment source] [Account] [Date range]
[Statement transaction | Internal payment | Amount | Match status]
[Match] [Unmatch with reason] [Resolve discrepancy]
[Reconciliation summary]
```

------------------------------------------------------------------------

# 10. Patient Portal

## 10.1 Patient navigation

``` text
[Home]
[Book appointment]
[My appointments]
[Medical records]
[Prescriptions]
[Reports]
[Invoices & payments]
[My profile]
[Notifications]
```

## 10.2 Patient dashboard

``` text
[Welcome, patient] [Patient ID]
┌────────────────────────────────────┬─────────────────────────────────┐
│ UPCOMING APPOINTMENT               │ QUICK ACTIONS                   │
│ [Practitioner] [Speciality]        │ [Book appointment]              │
│ [Date / time] [Branch]             │ [View records]                  │
│ [View details] [Reschedule]        │ [Pay invoice]                   │
├────────────────────────────────────┼─────────────────────────────────┤
│ RECENT PRESCRIPTIONS               │ RECENT RELEASED REPORTS         │
│ [Prescription] [Date] [View]       │ [Report] [Date] [View]          │
├────────────────────────────────────┴─────────────────────────────────┤
│ PENDING PAYMENTS / FOLLOW-UP REMINDERS                               │
└──────────────────────────────────────────────────────────────────────┘
```

## 10.3 Patient profile

``` text
[My profile]
[Profile photo]
[Name] [Patient ID]
[Personal details]
[Contact details]
[Emergency contact]
[Communication preferences]
[Consent and privacy]
[Edit permitted fields] [Submit verification request]
```

## 10.4 Patient appointment booking

``` text
STEP 1: [Choose speciality]
STEP 2: [Choose practitioner / first available]
STEP 3: [Choose branch]
STEP 4: [Choose service]
STEP 5: [Choose date and slot]
STEP 6: [Reason / booking questions / upload]
STEP 7: [Review fees and policy]
STEP 8: [Confirm / payment if required]
```

## 10.5 My appointments

``` text
[My appointments] [Upcoming] [Past] [Cancelled]
[Date | Practitioner | Speciality | Branch | Status | View]
```

Appointment detail: - Appointment reference. - Date and time. -
Practitioner. - Speciality. - Branch. - Service. - Booking reason
submitted by patient. - Instructions. - Status. - Reschedule / cancel
where allowed.

## 10.6 Medical records

``` text
[Medical records]
[Visit summaries] [Prescriptions] [Lab reports]
[Imaging reports] [Care plans] [Documents]

[Record title | Date | Practitioner | Status | View / Download]
```

Only records approved for patient release should appear.

## 10.7 Patient invoice and payment

``` text
[Invoices & payments]
[Invoice | Date | Description | Total | Paid | Balance | Status]
[Open invoice]
[Itemised details]
[Pay online, if enabled]
[Download receipt]
```

## 10.8 Patient notifications

``` text
[Notifications]
[All] [Appointments] [Reports] [Payments]
[Message title] [Safe summary] [Date] [Open]
[Notification preferences]
```

------------------------------------------------------------------------

# 11. Shared Screen Patterns and Modal Wireframes

## 11.1 Appointment quick-view drawer

``` text
┌─────────────────────────────────────────────┐
│ Appointment #REF                    [Close] │
│ [Status]                                    │
│ Patient: [Name] [UHID]                      │
│ Practitioner: [Name]                       │
│ Speciality: [Name]                          │
│ Date / time: [Date] [Time]                  │
│ Reason: [Patient-submitted summary]         │
│ Payment: [Status]                           │
│                                             │
│ [Open full record]                          │
│ [Check in] [Reschedule] [Cancel]            │
└─────────────────────────────────────────────┘
```

## 11.2 Confirmation modal

``` text
┌─────────────────────────────────────────────┐
│ Confirm action                              │
│                                             │
│ You are about to [action].                  │
│ Consequence: [plain-language explanation].  │
│                                             │
│ Reason [Textarea, if required]              │
│                                             │
│ [Go back]                    [Confirm action]│
└─────────────────────────────────────────────┘
```

## 11.3 Unsaved changes modal

``` text
You have unsaved changes.
[Continue editing] [Discard changes]
```

## 11.4 File upload panel

``` text
[Upload document]
[Drag file here or Browse]
Accepted file types: [configured]
Maximum file size: [configured]
[File name] [Size] [Upload progress] [Remove]
[Save attachment]
```

## 11.5 Empty state

``` text
[Relevant icon / illustration]
No [records] found
[Short explanation]
[Primary next action]
```

## 11.6 Permission denied

``` text
[Lock icon]
You do not have permission to view this information.
Contact your clinic administrator if you believe access is required.
[Back to previous page]
```

------------------------------------------------------------------------

# 12. Cross-Portal Workflow Wireframes

## 12.1 Booking to consultation

``` text
PATIENT / RECEPTION
[Register or find patient]
        ↓
[Select speciality and practitioner]
        ↓
[Choose slot and service]
        ↓
[Submit booking information]
        ↓
[Confirm appointment]
        ↓
[Patient arrives]
        ↓
RECEPTION
[Verify identity]
        ↓
[Check in]
        ↓
[Add to queue]
        ↓
NURSE / ASSISTANT (if applicable)
[Record vitals]
        ↓
PRACTITIONER
[Open patient context]
        ↓
[Complete speciality-specific encounter]
        ↓
[Diagnosis / plan / prescription / tests]
        ↓
[Sign encounter]
        ↓
FINANCE / RECEPTION
[Invoice and payment]
        ↓
PATIENT
[Released documents and follow-up]
```

## 12.2 Diagnostic order to result

``` text
PRACTITIONER
[Create diagnostic order]
        ↓
DIAGNOSTICS
[Accept order]
        ↓
[Collect sample / perform study]
        ↓
[Enter result and upload report]
        ↓
[Verify result]
        ↓
[Release to practitioner]
        ↓
PRACTITIONER
[Review result]
        ↓
[Update care plan / contact patient]
        ↓
PATIENT
[View released report]
```

## 12.3 Prescription to dispensing

``` text
PRACTITIONER
[Create and sign prescription]
        ↓
PHARMACY
[Review prescription]
        ↓
[Check stock and batch]
        ↓
[Dispense full / partial quantity]
        ↓
[Record dispensing and stock movement]
        ↓
FINANCE
[Bill / collect applicable charge]
        ↓
PATIENT
[Receive dispensing information]
```

## 12.4 Owner approval

``` text
STAFF / ADMIN
[Submit expense / refund / request]
        ↓
SYSTEM
[Validate required information]
        ↓
OWNER / AUTHORISED APPROVER
[Review request and attachments]
        ↓
[Approve / reject / request clarification]
        ↓
SYSTEM
[Record decision and notify requester]
        ↓
FINANCE / OPERATIONS
[Complete approved action]
```

------------------------------------------------------------------------

# 13. Responsive Wireframe Rules

## 13.1 Desktop

-   Persistent sidebar.
-   Multi-column dashboards.
-   Full data tables and filters.
-   Side drawers for quick details.
-   Full appointment calendar grid.
-   Consultation workspace with patient context and encounter form side
    by side.

## 13.2 Tablet

``` text
┌──────────────────────────────────────────────┐
│ [Menu] Clinic [Search] [Bell] [Avatar]       │
├──────────────────────────────────────────────┤
│ Page title                      [Action]     │
│ [Filter row, horizontally scrollable]        │
│ [Metric card] [Metric card]                  │
│ [Main content]                               │
│ [Secondary content]                          │
└──────────────────────────────────────────────┘
```

-   Collapsible navigation.
-   Two-column dashboard where possible.
-   Agenda or compact calendar.
-   Horizontally scrollable tables or prioritised columns.
-   Sticky save actions on long forms.

## 13.3 Mobile

``` text
┌──────────────────────────────┐
│ [Menu] Clinic        [Bell]   │
├──────────────────────────────┤
│ Page title                   │
│ [Primary action]             │
│ [Search................]     │
│ [Filter ▼]                   │
│                              │
│ ┌──────────────────────────┐ │
│ │ Record / appointment     │ │
│ │ Key details              │ │
│ │ [Status]                 │ │
│ │ [Open] [More]            │ │
│ └──────────────────────────┘ │
│                              │
├──────────────────────────────┤
│ [Home] [Calendar] [Patients] │
│ [Tasks] [Profile]            │
└──────────────────────────────┘
```

-   Single-column forms.
-   Large touch targets.
-   Appointment agenda instead of dense time-grid calendar.
-   Cards instead of wide tables.
-   Keep patient identity visible on clinical screens.
-   Avoid placing sign / finalise next to ordinary save actions without
    separation.

------------------------------------------------------------------------

# 14. Portal-by-Portal Screen Inventory

  -----------------------------------------------------------------------
  Portal                  Screen                  Key content / controls
  ----------------------- ----------------------- -----------------------
  Shared                  Sign in                 Clinic identifier,
                                                  username, password, MFA

  Shared                  Password recovery       Email, reset token, new
                                                  password

  Shared                  User profile            Details, security,
                                                  preferences

  Shared                  Notifications           Categories, unread,
                                                  linked record

  Shared                  Global search           Permission-aware entity
                                                  results

  Owner                   Dashboard               KPIs, charts,
                                                  approvals, alerts

  Owner                   Patient directory       Search, filters,
                                                  export, profile

  Owner                   Patient profile         Tabs, records,
                                                  permitted clinical data

  Owner                   Branch list             Branches, managers,
                                                  status

  Owner                   Branch form             Address, hours,
                                                  manager, status

  Owner                   Branch detail           Departments,
                                                  practitioners,
                                                  resources

  Owner                   Department list         Departments, branches,
                                                  heads

  Owner                   Speciality list         Specialities,
                                                  templates, services

  Owner                   Speciality form         Department, duration,
                                                  templates

  Owner                   Practitioner list       Speciality, branch,
                                                  fee, availability

  Owner                   Practitioner profile    Professional details,
                                                  schedule, performance

  Owner                   Practitioner form       Profile,
                                                  qualifications,
                                                  assignments

  Owner                   Staff list              Role, team, branch,
                                                  status

  Owner                   Staff profile           Employment, access,
                                                  leave, attendance

  Owner                   Team list/detail        Lead, members,
                                                  assignments

  Owner                   Finance overview        Collections, invoices,
                                                  expenses, refunds

  Owner                   Expense list/detail     Vendor, amount,
                                                  evidence, status

  Owner                   Approval inbox/detail   Request, evidence,
                                                  decision

  Owner                   Reports                 Filters, metrics,
                                                  charts, exports

  Owner                   Roles                   Role list and
                                                  permission matrix

  Owner                   Audit logs              Actor, action, record,
                                                  timestamp

  Owner                   Clinic settings         Policies, branding,
                                                  integrations

  Admin                   Dashboard               Appointments, queue,
                                                  staff, alerts

  Admin                   Appointment management  Calendar, list, detail,
                                                  status

  Admin                   Service catalogue       Service, duration, fee,
                                                  branch

  Admin                   Configuration           Assigned clinic
                                                  settings

  Reception               Dashboard               Bookings, queue,
                                                  availability

  Reception               Patient registration    Identity, contact,
                                                  consent

  Reception               Patient directory       Search, duplicate
                                                  matching

  Reception               Appointment calendar    Day, week, month,
                                                  agenda

  Reception               Booking wizard          Patient through
                                                  confirmation

  Reception               Appointment detail      Booking data, status,
                                                  payment

  Reception               Check-in                Identity, arrival,
                                                  queue

  Reception               Waiting queue           Queue order, wait,
                                                  actions

  Reception               Walk-in                 Patient, speciality,
                                                  slot, queue

  Reception               Payment                 Invoice, amount,
                                                  method, receipt

  Practitioner            Dashboard               Schedule, queue,
                                                  pending results

  Practitioner            Calendar                Availability,
                                                  appointment cards

  Practitioner            Patient queue           Patient, wait, clinical
                                                  alerts

  Practitioner            Patient profile         History, medications,
                                                  reports

  Practitioner            Consultation workspace  Notes, vitals, exam,
                                                  diagnosis, plan

  Practitioner            Template selector       Speciality, template,
                                                  version

  Practitioner / Admin    Form builder            Sections, fields,
                                                  rules, preview

  Practitioner            Diagnosis               Search and add
                                                  diagnoses

  Practitioner            Prescription            Medicine, dosage, issue

  Practitioner            Diagnostic order        Test, indication,
                                                  priority

  Practitioner            Referral                Destination, reason,
                                                  summary

  Practitioner            Follow-up               Date, reason, booking

  Nurse                   Dashboard               Assigned patients and
                                                  tasks

  Nurse                   Patient list            Assigned patient and
                                                  task

  Nurse                   Vitals                  Measurements, units,
                                                  notes

  Nurse                   Task detail             Checklist, completion,
                                                  escalation

  Diagnostics             Dashboard               Orders, samples,
                                                  results

  Diagnostics             Order list/detail       Patient, test, status,
                                                  indication

  Diagnostics             Sample collection       Specimen, barcode,
                                                  collector

  Diagnostics             Result entry            Value, unit, range,
                                                  attachment

  Diagnostics             Verification            Review, return, release

  Pharmacy                Dashboard               Prescriptions, stock,
                                                  expiry

  Pharmacy                Prescription queue      Patient, prescriber,
                                                  status

  Pharmacy                Dispensing              Batch, quantity,
                                                  fulfilment

  Pharmacy                Medicine catalogue      Product, strength, form

  Pharmacy                Inventory               Stock, batch, expiry,
                                                  location

  Pharmacy                Suppliers               Supplier details and
                                                  history

  Pharmacy                Purchase order          Items, quantities,
                                                  cost, approval

  Pharmacy                Goods received          Received quantities,
                                                  batches

  Pharmacy                Stock adjustment        Quantity, reason,
                                                  approval

  Finance                 Dashboard               Collections, balances,
                                                  reconciliation

  Finance                 Invoice list/detail     Items, totals,
                                                  allocations

  Finance                 Record payment          Amount, method,
                                                  reference

  Finance                 Refund                  Original transaction,
                                                  approval

  Finance                 Expenses                Vendor, category,
                                                  evidence

  Finance                 Reconciliation          Statement matching and
                                                  exceptions

  Patient                 Dashboard               Appointment, records,
                                                  payments

  Patient                 Profile                 Personal details,
                                                  consent

  Patient                 Booking                 Speciality through
                                                  confirmation

  Patient                 Appointments            Upcoming, past,
                                                  cancelled

  Patient                 Medical records         Released records and
                                                  reports

  Patient                 Prescriptions           Issued prescriptions

  Patient                 Invoices                Balance, online
                                                  payment, receipt

  Patient                 Notifications           Appointment, report,
                                                  payment alerts
  -----------------------------------------------------------------------

------------------------------------------------------------------------

# 15. Final Design QA Checklist

Before approving any wireframe:

-   [ ] Correct portal and role are identified.
-   [ ] Sidebar and breadcrumb are defined.
-   [ ] Page title and primary action are clear.
-   [ ] Every field has a label, type, and validation.
-   [ ] Every table has columns, filters, sorting, and row actions.
-   [ ] Every status has a clear label and transition rules.
-   [ ] Permission requirements are specified.
-   [ ] Sensitive clinical information is appropriately restricted.
-   [ ] Loading, empty, error, and success states are included.
-   [ ] Destructive actions have confirmation and audit requirements.
-   [ ] Responsive layout is documented.
-   [ ] Keyboard and accessibility requirements are considered.
-   [ ] Links to related workflows are defined.
-   [ ] Data shown on the screen has an identified source.
-   [ ] No screen creates a separate duplicate patient or appointment
    record unnecessarily.

## Final UX principle

Build one coherent application with a shared design system and shared
underlying records. Each portal should provide a focused workspace for
its users. The Clinic Owner should have broad operational and financial
oversight, while sensitive clinical access remains explicitly
permissioned, purpose-limited, and audited. Speciality-specific
experiences should be driven by configurable templates rather than
separate hardcoded applications.
