# HR portal

How the HR portal works, for clinic owners, managers and HR, and for whoever looks after the code.

## Who can do what

An employee is the same account as in Staff & roles. The HR portal adds an HR record to it: nobody is entered twice.

| Part | Owner | HR | Manager | Everyone else |
| --- | --- | --- | --- | --- |
| Employees, leave, shifts, performance, recruitment, announcements | Yes | Yes | Yes | No |
| Payroll and bank details | Yes | Yes | Only if the owner allows it | No |
| HR: own leave, shifts, payslips, reviews, announcements, details | Yes | Yes | Yes | Yes |

- Two roles are new: **HR**, and **Other staff** for people without a part of the app of their own, such as housekeeping.
- Each part is a permission in Staff & roles, Roles & permissions, so a clinic can change this or make its own role.
- Apart from the owner, nobody approves their own leave, shift change or payroll, or changes their own salary.
- Clinic setup, Modules turns the whole portal off. What was recorded is kept.

## The parts

- **Overview.** Who is in today, what waits for a decision, this month's payroll and people by department. Each figure opens its list.
- **Employees.** Each person has one record, with tabs for details, documents, leave, pay and performance. It holds the department, designation, joining date, employment type and status, who they report to, documents with an expiry date, and onboarding steps. *Add employee* sends the usual staff invite, so every employee needs an email address.
- **Attendance.** The existing Attendance pages. The report now also has overtime: time past the planned hours, from 30 minutes a day.
- **Leave.** Staff ask on their HR page. The approver sees who else is off, the patients booked and the days left. Leave settings hold the types, the days a year, and whether a type is paid. Days left over don't move to the next year.
- **Shifts.** A day, week or month for everyone, with how many people work each day. *Plan shifts* sets a shift for several people and days at once; nothing counts until it is saved. A planned shift replaces the person's usual hours that day, for attendance and for patient booking. Staff can ask for another shift, a day off or a swap; the colleague agrees to a swap first.
- **Payroll.** A salary has basic pay, allowances, deductions and an overtime rate, from a chosen month. *Start payroll* works out a month from leave and attendance. It is then approved, and marked as paid, which can also add it to Expenses. Once approved, *Bank list* downloads each person's account and net pay as CSV. It needs the payroll permission, and each download is in the audit log.
- **Performance.** Goals with progress, feedback, and reviews: the person's own words, the reviewer's ratings, then the person reads it.
- **Recruitment.** Jobs, candidates with their CV, and interviews. Candidates are on a board by stage: drag a card, or choose the stage on it. *Hire* opens the staff invite, filled in.
- **Announcements.** For everyone, a role or a department. A policy can ask each person to confirm they have read it. Clinic holidays show here too.
- **HR reports.** Employees, attendance, leave and payroll, by person or by department, with the main figures and a chart above the list, as CSV or PDF. Each export is in the audit log.

Everyone's own **HR** page opens on an overview: what they need to do, their next 7 days, leave left, the last payslip and announcements.

## Good to know

- Taxes and social security aren't worked out. Add them as deductions, and check the rules for your country.
- Payroll counts absences only where Attendance is on. Otherwise only unpaid leave comes off.
- The app doesn't send messages to candidates.
- Bank and tax numbers are encrypted, and only payroll and the person can see them.

## In the code

- Database: `server/migrations/064_hr_portal.sql`
- Server: `server/src/routes/clinicHr.js`, `server/src/routes/clinicLeave.js`, `server/src/services/hr/`, `server/src/services/leave.js`
- Pages: `client/src/clinic/hr/`
- Tests: `e2e/api/hr-*.spec.js`, `e2e/api/clinic-leave.spec.js`, `e2e/ui/hr.spec.js`
