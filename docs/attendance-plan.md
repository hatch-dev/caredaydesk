# Staff attendance: implementation plan

Status: approved on 29 December 2026 with all recommended answers. All three stages are on `main` and UAT. The calendar (section 8) was asked for afterwards; it is built on the branch `feat/attendance-calendar` and is not on `main` or UAT.

## 1. What it does

- Every staff member checks in when they start work and checks out when they finish, from their Dashboard.
- Everyone sees their own attendance.
- The owner sees everyone's: who is in today, each person's full record, and reports to export. The owner can correct mistakes.

This covers all eight clinic roles (owner, manager, practitioner, reception, nurse, lab, pharmacy, finance), the clinic admin, and any custom role a clinic creates. Patients, platform admins and CareDayDesk support sessions are not part of it.

**Left out:** payroll and salary, overtime pay, leave requests and approvals, shift rosters, departments and teams, fingerprint or face devices, and location tracking.

## 2. Decisions

Each was approved as recommended.

| # | Question | Recommended | Alternative |
| --- | --- | --- | --- |
| 1 | Who sees everyone's attendance? | Owner always. Managers too, by default; the owner can switch it off in Staff & roles | Owner only |
| 2 | How do we know someone is at the clinic? | Allow check-in from any device. In stage 3, mark check-ins made away from the clinic's internet connection | Refuse check-ins from anywhere else |
| 3 | Whose hours decide who is late? | Each person can have their own weekly hours. Until these are set, the clinic's opening hours apply | Opening hours for everyone |
| 4 | When is someone late? | More than 10 minutes after their start time. The clinic can change the 10 | A fixed limit |
| 5 | How is leave recorded for staff who aren't practitioners? | A manager enters it on the person's page, with no request or approval | Not recorded, so they show as absent |
| 6 | How do staff fix a mistake? | They send a short correction request, and the owner or a manager accepts or declines it | They ask in person |
| 7 | Is the owner's own attendance counted? | The owner can check in but is never marked late or absent, unless they choose to be | Counted like everyone else |

## 3. What we have today

| Area | Today | What it means for attendance |
| --- | --- | --- |
| Check-in and check-out | Nothing exists for staff. "Check in" already means a patient arriving | Staff screens say "Check in to work" so the two aren't confused |
| Working hours | Only practitioners have weekly hours, and online booking uses them | Other staff need their own hours, kept apart so booking isn't affected |
| Leave | Only practitioners can have leave entered | Open the same leave entry to all staff |
| Holidays and opening hours | Set in Clinic setup | Used as they are |
| Permissions | Set per role, including custom roles | Add one permission |
| Reports | Tabs with a date range, CSV and PDF export | Add one tab |
| Notifications, audit log | Shared across the app | Add attendance to both |
| Sign-in | Staff are signed out after 30 idle minutes, or 12 hours at most | Signing in or out must never count as checking in or out |

## 4. Rules

**Checking in and out**
1. The time always comes from the server, never from the person's device, and is shown in the clinic's time zone.
2. A person has at most one open check-in. Pressing the button twice, or on two devices, records it once.
3. A day can have several check-ins, so a lunch break or a split shift is a check-out followed by a new check-in.
4. A shift that passes midnight belongs to the day it started.
5. People check in only for themselves. On a shared computer, the card shows the name of the person signed in.
6. Deactivating someone checks them out at that moment. Their records stay.

**Forgotten check-out**
- After 16 hours, an open check-in is marked **No check-out**. The system never guesses a time, so those hours stay uncounted until someone corrects them.
- The person can still check in the next day.

**Status of each day**

| Status | When |
| --- | --- |
| Present | Checked in within the allowed minutes |
| Late | First check-in is after the start time plus the allowed minutes |
| Left early | Last check-out is before the end time minus the allowed minutes. Can appear together with Late |
| No check-out | See above |
| Absent | Expected to work, but no check-in by the end of the day |
| On leave | Leave was entered for that day |
| Holiday, Day off | Clinic holiday, or not a working day for that person |

- Someone who works on a holiday, day off or leave day shows their hours and is never late.
- **Worked hours** are the time between check-ins and check-outs. They are shown beside expected hours, with no overtime calculation.
- Each day keeps the hours that were expected at the time. Changing someone's hours later doesn't alter past records.
- Nobody is marked absent for days before attendance was turned on, before they joined, or after they were deactivated. The day it is turned on doesn't count either, because staff may already be at work.

**Corrections**
- Every correction needs a reason. The original time, the new time, who changed it and why are all kept.
- Only the owner corrects the records of managers and of themselves. The owner's corrections to their own record are logged like any other.

## 5. Who can do what

One new permission, **Staff attendance**, in the Admin group of the role editor, with three levels: *Own only*, *See everyone*, and *See and correct everyone*.

| Role | Default | Check in and out, own record | See everyone, reports | Correct, approve requests |
| --- | --- | --- | --- | --- |
| Owner | See and correct (fixed) | Yes | Yes | Yes |
| Manager, clinic admin | See and correct | Yes | Yes | Yes, except their own, other managers' and the owner's |
| Practitioner, reception, nurse, lab, pharmacy, finance | Own only | Yes | No | No |
| Custom roles | Own only | Yes | If the owner allows it | If the owner allows it |

*See everyone* suits an accountant who needs the hours but shouldn't change them. Turning attendance on or off, and setting hours and leave, stays with whoever can manage Clinic setup.

## 6. Screens

**Dashboard card (everyone).** At the top of every role's Dashboard, above Tasks.

```text
Not in yet    | Your day: 09:00–18:00                [Check in to work] |
Working       | Working since 09:04                  [Check out]        |
Finished      | Worked 8 h 12 min today              [Check in again]   |
```

**Attendance page.** A new menu item under Tasks, for everyone. Staff see only *My attendance*. People with the permission also get *Today* and *Records*.

```text
My attendance    December 2026 [<] [>]
Present 18 · Late 2 · Absent 0 · On leave 1 · Worked 151 h of 160 h
Date        In      Out     Worked    Status
Mon 28 Dec  09:04   18:10   8 h 06    Present
Tue 29 Dec  09:22   –       –         Late · working now       [Ask for a correction]

Today            In 6 · Not in yet 2 · On leave 1
Name              Role         Expected      In      Out     Status
Leela Thomas      Reception    09:00–18:00   08:56   –       Working
Tara Bose         Lab          09:00–18:00   –       –       Not in yet

Records          [Date range] [Person] [Role] [Status]
One row per person per day. Opening a row shows each check-in and check-out, any
corrections, and [Correct] for those allowed.
```

**Changes to existing screens**
- **Staff & roles, a person's page:** working hours and leave for every role, a "Count attendance" switch, and a link to their records.
- **Reports, Team and services:** a new *Attendance* tab.
- **Clinic setup, Modules:** attendance on or off, and the allowed minutes.
- **Signing out while still checked in:** asks "Check out too?". Being signed out for inactivity doesn't ask and doesn't check anyone out.

**Attendance report.** One row per person for the chosen dates: days expected, present, late, left early, absent, on leave, missing check-outs, hours worked and hours expected. It exports to CSV and PDF like the other tabs, plus a day-by-day CSV.

**Notifications**

| Who | What | When |
| --- | --- | --- |
| Staff member | You didn't check out yesterday | Next morning |
| Staff member | Your record was corrected, or your request was answered | At once |
| Owner and managers | A correction request is waiting | At once |
| Owner and managers | Yesterday's absences and missing check-outs, in one message | Next morning |

There is no alert for each late arrival, because the Today tab already shows it.

## 7. Technical design

### Database: one new migration

Number 060, or the next free one when the build starts. 059 belongs to the staff tasks work.

| Table or column | Holds |
| --- | --- |
| `attendance_days` | One row per person per day: expected hours that day, kind of day (work, leave, holiday, off), closing time. Unique on person and day |
| `attendance_entries` | Each check-in and check-out: in and out times, network address and device for each, whether the check-out is missing. A unique index allows one open entry per person |
| `attendance_requests` (stage 2) | Correction requests: day, times asked for, reason, status, who decided and when |
| `clinic_users.work_hours` | Weekly hours of staff who aren't practitioners. Practitioners keep `weekly_schedule` |
| `clinic_users.attendance_counted` | Whether they can be marked late or absent. On for everyone except the owner |
| `attendance_entries.in_away` (stage 3) | Whether the check-in came from another connection than the clinic's, as saved at that moment |
| `clinics.settings.attendance` | On or off, the date it was turned on, allowed minutes, the clinic's internet connections (stage 3) |

- **Separate hours column:** booking reads `weekly_schedule` directly. If a receptionist with early hours later became a practitioner, sharing the column could offer patients times when the clinic is closed.
- **Own on/off setting:** the existing Modules switches count as on until someone turns them off. Attendance must start off, or every clinic would begin recording absences on the day we deploy.
- **Leave** uses the existing `clinic_staff_leave` table. The unused request columns stay unused.

### Server

New files: `services/attendance.js` (rules and records), `services/attendanceClose.js` (closing the day), `routes/clinicAttendance.js`.

| Request | Who | Purpose |
| --- | --- | --- |
| `GET /attendance/me` | Everyone | Card state and own month |
| `POST /attendance/check-in`, `/check-out` | Everyone | Record the time |
| `GET /attendance/today` | See everyone | Today tab |
| `GET /attendance/records` | See everyone | Records, with filters and paging |
| `PUT /attendance/people/:userId/days/:day` | Correct everyone | Correct a day, with a reason |
| `POST /attendance/requests`, `POST /attendance/requests/:id/decide` | Everyone; correct everyone | Correction requests |
| `GET`, `PUT /attendance/settings` | Clinic setup | On or off, allowed minutes |
| `GET /reports/sections/attendance` | See everyone | Report tab |

- The report tab checks the attendance permission as well as the reports one. Otherwise finance staff, who see all reports, would also see everyone's attendance.
- **Closing the day:** a job every 10 minutes, built like `dailyNotifications.js`, closes each finished day in the clinic's time zone and marks absences. It catches up on missed days after a restart, and running it twice changes nothing.
- Support sessions are refused. Suspended clinics can read but not record, as with Tasks.

### Existing files that change

| File | Change |
| --- | --- |
| `server/src/lib/clinicRoles.js` | The permission and its role defaults |
| `server/src/services/staff.js`, `clinicWorkspace.js` | Hours and leave for all roles; check out on deactivation |
| `server/src/services/reportSections.js` | Attendance section |
| `server/src/lib/notificationKinds.js`, `services/notifyEvents.js` | Attendance notifications |
| `server/src/services/auditData.js`, `auditLabels.js` | Attendance area and labels |
| `server/src/index.js`, `routes/clinicWorkspace.js` | Start the job, add the routes |
| `client/src/clinic/ClinicLayout.jsx`, `ClinicApp.jsx` | Menu item, page address, sign-out question |
| `client/src/clinic/ClinicHome.jsx` | The card, beside `TaskBox` on both dashboards |
| `client/src/clinic/staff/StaffDetail.jsx`, `StaffHours.jsx` | Hours and leave for all roles |
| `client/src/clinic/Reports.jsx`, `ReportSections.jsx`, `SetupModules.jsx` | Report tab, on/off switch |

New screens: `client/src/clinic/Attendance.jsx` and `AttendanceCard.jsx`.

### Privacy

- Staff see only their own records. Network address and device appear only when someone who can see everyone opens a record.
- Corrections, settings changes and report exports go to the audit log.
- Clinics should tell their staff that attendance is recorded.

## 8. Build stages

Each stage is shown to you locally before the next one starts. Nothing goes to UAT without your approval.

| Stage | Includes | Finished when |
| --- | --- | --- |
| **1. Core** | On/off setting, permission, check-in and check-out card, My attendance, Today, Records, working hours and leave for all roles, day closing, corrections by owner and manager, audit log | All eight roles and a custom role can check in and out, and the owner can see and correct every record |
| **2. Reports and follow-up** | Attendance report with CSV and PDF, correction requests, notifications, sign-out question | The owner can export a month that matches the daily records |
| **3. Location check** | Save the clinic's internet address and mark check-ins made elsewhere | A check-in on mobile data is marked, and one on the clinic's Wi-Fi isn't |

Stage 3 only marks check-ins and never blocks them. Many clinics' internet addresses change from time to time, and staff may be on mobile data, so a mark is a prompt to ask, not proof.

How stage 3 works: whoever manages the clinic setup presses Save this connection at the clinic (up to five connections). A check-in from any other connection shows "Not on clinic internet" in Today, Records and the day itself, and the person sees it on their own days too. Changing the saved connections never changes earlier check-ins.

### Calendar (added after the three stages)

- **Views:** day, week, month and year, back to the first recorded day. Everyone's is a grid with a row per person; choosing a person shows their own calendar. Staff see their own under My attendance, in place of the list.
- **Filters:** staff member, role, status, month and year. There is no team filter, because teams aren't part of the app.
- **Totals:** working days, present, half days, absent, late and leave, for the whole period up to yesterday. Half days and late days are also in present. The status filter changes the days shown, not the totals.
- **Half day:** a finished working day with less than 75% of its expected hours worked.
- **CSV:** the days shown, then each person's totals. Each export goes to the audit log.
- **History:** a day's record and the hours expected that day are kept for good, and stay when someone leaves.

## 9. Testing

- **Rules:** late and early limits, split shifts, shifts past midnight, clock changes, holidays, leave, changed hours, forgotten check-outs, and the day job running twice or after a gap.
- **Access:** every role, a custom role, support sessions, suspended clinics, and one clinic trying to read another's records.
- **Double presses:** the same person checking in twice at the same moment, from two devices.
- **Screens:** the card and the Attendance page for each role, on desktop and phone.
- **Nothing else breaks:** online booking times stay the same after the changes to hours and leave, and the existing tests pass.
- **Demo workbook:** add attendance cases to the 84 already there.

## 10. Rollout

1. Finish and merge the staff tasks work on `feat/staff-tasks-control` first. It changes several of the same files.
2. Build on a new branch from `main`.
3. Deploy to UAT with attendance off, then turn it on for one test clinic.
4. Set staff hours before turning it on at a real clinic. Otherwise part-time staff are measured against the full opening hours.

## 11. Risks

| Risk | What we do |
| --- | --- |
| Someone checks in from home, or a colleague uses their sign-in | Device and network address are recorded; stage 3 marks check-ins made elsewhere. The system can't fully prevent it |
| Staff forget to check out | Sign-out question, next-morning reminder, clear No check-out status |
| Part-time staff wrongly shown as late or absent | Own weekly hours for each person |
| Staff who share a computer have to sign in to check in | They can use their own phone. A shared check-in screen with a PIN could be added later if clinics ask |
