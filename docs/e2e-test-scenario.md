# CareDayDesk: end-to-end manual test scenario

One continuous story: the platform admin creates a clinic. The owner sets it up and brings in the team. A patient books online and comes in for a visit, gets billed and pays. Then the clinic reviews the reports and the audit trail.

Each test case depends on the ones before it, so **run them in order**. Record a result for each case before you start the next one. If a case fails, log it in the [defect log](#defect-log) and keep going wherever you can. Mark a case that can't run because of an earlier failure **Blocked**.

---

## 0. Before you start

### 0.1 Where to test

| | Local (development) | UAT (live) |
|---|---|---|
| Admin panel | http://localhost:5173 | https://cloud.hatch2web.com/caredaydesk |
| Clinic app | http://localhost:5173/clinic/`<workspace>` | https://cloud.hatch2web.com/caredaydesk/clinic/`<workspace>` |
| Patient portal | http://localhost:5173/book | https://cloud.hatch2web.com/caredaydesk/book |
| Email | Real email if SMTP is set in `server/.env`, otherwise written to `server/.outbox/` | Real email (Gmail SMTP) |
| SMS / WhatsApp | Written to `server/.outbox/`; sign-in codes are also shown on screen ("Development: the code is …") | **Not connected.** Sends are logged as *Failed*. Patients sign in **by email**, not by mobile |
| Online deposits | Test gateway available (Pay successfully / Decline payment) | **Not available.** Skip the steps marked *Local only* |
| Admin 2-step | On | Off (ADMIN_TWO_STEP=off), so there's no code step for the admin |

Steps that behave differently on UAT are marked **UAT:**.

### 0.2 What you need

- Two browser windows: a **normal** window for clinic staff and a **private/incognito** window for the patient. You'll also need a third, private window in a different browser when two staff members must be signed in at once.
- An authenticator app on your phone (Google Authenticator, Microsoft Authenticator or similar).
- Access to the test email inboxes below. The yopmail.com addresses are public inboxes, so use them only for test data.
- Small test files: one **PNG** logo, one **JPG** image and one **PDF** (under 10 MB), plus one **.txt** file for the negative test.

### 0.3 Test data (use these exact values)

| Who / what | Value |
|---|---|
| Clinic display name | **Sunrise Dental & Physio** |
| Workspace name | **sunrise-dental-physio** (if it's taken, use sunrise-dental-physio2 and use that everywhere) |
| Specialties | Dentistry (primary), Physiotherapy |
| Clinic address | 12, 80 Feet Road, Indiranagar, Bengaluru, Karnataka 560038, India |
| Clinic phone / email | +91 80 4123 4510 · sunrise.desk@yopmail.com |
| Owner (practitioner: Dentist) | Dr. Asha Menon · asha.sunrise@yopmail.com · 98450 12345 |
| Practitioner (Physiotherapist) | Rahul Verma · rahul.sunrise@yopmail.com · 98450 12346 · Reg. no. KA-PT-2019-0412 |
| Reception | Anita Rao · anita.sunrise@yopmail.com · 98450 12347 |
| Nurse | Meena Iyer · meena.sunrise@yopmail.com · 98450 12348 |
| Clinic manager | Vikram Shah · vikram.sunrise@yopmail.com · 98450 12349 |
| Staff password (all) | **Sunrise-Clinic-2026!** |
| Desk patient | Priya Sharma · DOB 12-04-1990 · Female · 98450 41001 · allergy Penicillin |
| Duplicate test patients | P Sharma / Riya Sharma · DOB 12-04-1990 · 98450 41001 |
| Walk-in patient | Kiran Patel · DOB 01-02-1985 · Male · 98450 71001 |
| Self-registration patient | Ravi Kumar · ravi.sunrise@yopmail.com |
| Portal patient | Arjun Nair · arjun.sunrise@yopmail.com · DOB 14-05-1990 · Male |
| Cancelled-invite test (TC-D14) | Temp Tester · temp.sunrise@yopmail.com · 98450 12350 |
| Portal family member | Aarav Nair · DOB 02-03-2016 · Male (Child) |

### 0.4 How to record a result

Every case ends with a result line. Replace the box you need: `☐` becomes `☒`.

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## A. Platform admin

### TC-A01 Admin sign-in
**Window:** normal · **Who:** platform admin

| # | Step | Expected result |
|---|---|---|
| 1 | Open the admin panel's `/clinics` address while signed out | You're sent to the sign-in page, titled "Welcome back". **Continue** is disabled |
| 2 | Enter the admin email and a wrong password, then click **Continue** | "Email or password is incorrect. 4 tries left." The password box is cleared |
| 3 | Enter the right password and click **Continue** | Local: the 2-step code page opens (first time: "Set up two-step verification" with a QR code). **UAT:** you go straight in |
| 4 | *Local, first time only:* scan the QR code, type a wrong code, then the right one | The wrong code shows "didn't work". The right one shows "Two-step verification is on" with 10 backup codes |
| 5 | *Local, first time only:* click **Download**, tick "I've stored my backup codes safely", then **Continue to dashboard** | The file caredaydesk-backup-codes.txt downloads, and you land back on `/clinics` (the page you asked for first) |
| 6 | Reload the page | You're still signed in |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-A02 Admin dashboard and clinics list
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Dashboard** | It shows the platform totals and charts. There's no "Platform alerts" card |
| 2 | Click **Clinics** | The list shows the Active, On trial and Past due cards, and every existing clinic |
| 3 | Search for a clinic by name | The list narrows to the matches |
| 4 | In the header search box ("Search clinics by name, workspace or city"), type `sun` | A list of matching clinics drops down. Typing `zzz` shows "No clinics match." |
| 5 | Type `sun` again and press **Enter** | The first matching clinic's page opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-A03 Create clinic, step 1: Details
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Create clinic** | The wizard opens at Step 1 of 5 |
| 2 | Click **Save and continue** with every field empty | An error shows under each required field (display name, specialties, email, address, phone) |
| 3 | Check the country | India is chosen by default and shows its flag |
| 4 | Enter the display name, then pick the specialties Dentistry and Physiotherapy with Dentistry as primary | Both show as chips, with Dentistry marked as primary |
| 5 | Enter the phone as `12345` | An error says the phone isn't valid for India |
| 6 | Fill in the correct address, state (Karnataka), city (Bengaluru), PIN 560038, phone and email from 0.3, then **Save and continue** | Step 2 opens. The "so far" summary on the side shows the clinic |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-A04 Create clinic, step 2: Workspace
| # | Step | Expected result |
|---|---|---|
| 1 | Type the workspace name `sunrise-dental-physio` | It shows as available, with the sign-in link and the booking link, each with a **Copy link** button |
| 2 | Type the name of a workspace that already exists | It shows as taken |
| 3 | Set it back to `sunrise-dental-physio`. Check the time zone | Asia/Kolkata |
| 4 | Choose **Not registered** for tax, leave the invoice prefix empty, then **Save and continue** | Step 3 opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-A05 Create clinic, step 3: Plan
| # | Step | Expected result |
|---|---|---|
| 1 | Look at the plans | Only **Free** is offered, and it's already chosen. "New clinics start on the Free plan". There are no seats, billing cycle or trial fields |
| 2 | Click **Save and continue** | Step 4, "Owner account", opens. The summary says "Free · 4 practitioners" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-A06 Create clinic, step 4: Owner account
| # | Step | Expected result |
|---|---|---|
| 1 | Check the 2-step box | "Two-factor sign-in required (owners and managers)" is ticked |
| 2 | Check the country code in front of Mobile | +91 with the Indian flag |
| 3 | Enter the owner's name, email and mobile, and set "Practitioner" to **Yes · Dentist** | Only the clinic's specialties are offered as practitioner types |
| 4 | Click **Save and review** | Step 5, "Review & create", opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-A07 Create clinic, step 5: Review & create
| # | Step | Expected result |
|---|---|---|
| 1 | Check the summary | Its rows are Clinic, Workspace, Region, Plan and Owner, all with the values you entered |
| 2 | Click **Back** twice, then come forward again | Your entries are kept (the mobile shows +91 and the number separately) |
| 3 | Click **Create clinic workspace** | The ready page says "Sunrise Dental & Physio is ready" and "Dr. Asha Menon has been invited…" |
| 4 | Check the details | The booking page is "Off until the owner publishes". It shows the owner's email and a link expiry date. Email: sent (Local: outbox). **UAT:** SMS shows not sent/failed |
| 5 | Click **Copy invite link** and keep the link for TC-B01 | The link is copied |
| 6 | Open the owner's inbox | An email "Set up Sunrise Dental & Physio on CareDayDesk" has arrived with the same link |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-A08 Clinic page and plan limits
Seat limits are off for now: a clinic can invite as many practitioners and staff as it needs, whatever its plan. Step 2 only checks that the admin can still change the included staff logins.

| # | Step | Expected result |
|---|---|---|
| 1 | Open **Clinics › Sunrise Dental & Physio** | The page has only the **Overview** and **Activity log** tabs. It shows Free, the owner and "Not published yet" |
| 2 | Under **Usage and limits**, click **Edit limits**, set **Staff logins** to **4** and click **Save** | "Staff sign-ins: 0 of 4 included". The Activity log gets an entry for the change |
| 3 | Edit the clinic's "About" or email section and save | "Saved: …" confirms it. Change it back afterwards |
| 4 | Open **Activity log** | It lists the clinic creation and the limit change, with the admin as the actor |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## B. Owner onboarding

### TC-B01 Owner accepts the invite
**Window:** private · **Who:** Dr. Asha Menon

| # | Step | Expected result |
|---|---|---|
| 1 | Open the invite link | Local, with SMS on: "Confirm your mobile" first. Click **Send code**, type a wrong code ("didn't match"), then the right one. **UAT:** this step is skipped |
| 2 | Look at the page | "Set up your account", the clinic name, "Owner invite", "Hi Dr. Asha Menon, you're the owner…". The steps are 1 Password, 2 Scan QR, 3 Enter code |
| 3 | Type `sunriseclinic` and watch the rules | Only "At least 12 characters" turns green, and **Continue** stays disabled |
| 4 | Type `Sunrise-Clinic-2026!` in both boxes | All 5 rules turn green. The hint says to agree to confidentiality |
| 5 | Tick "I agree to keep patient information confidential." and click **Continue** | Step 2 of 3 shows the QR code |
| 6 | Click **Back** | The password is still filled in. Click **Continue** again |
| 7 | Scan the QR code and click **Continue** | Step 3 of 3: "Enter the 6-digit code" |
| 8 | Enter a wrong code and click **Create my account** | An error shows and you stay on step 3 |
| 9 | Enter the right code and click **Create my account** | "Two-step verification is on", with backup codes |
| 10 | Tick "I've stored my backup codes safely" and click **Finish** | "You're all set", with an **Open sign-in page** link |
| 11 | Open the invite link again | It says the link has been used or is no longer valid |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-B02 Owner signs in to the clinic
**Window:** normal (sign out of the admin panel, or use another browser)

| # | Step | Expected result |
|---|---|---|
| 1 | Open `/clinic/sunrise-dental-physio` | You're sent to `/clinic/sunrise-dental-physio/sign-in`: "Welcome back", "Staff sign-in", the clinic name. A **Book or manage an appointment** link is shown |
| 2 | Enter a wrong password | "Email or password is incorrect. 4 tries left." |
| 3 | Enter the right password, then the authenticator code, and click **Verify and sign in** | The Dashboard opens with "Good morning/afternoon/evening, Asha" and "Sunrise Dental & Physio · Owner" |
| 4 | Look at the setup banner | It shows **1 of 7 done** and a **Next step: clinic profile and hours** button. There's no step list on the Dashboard |
| 5 | Look at the sidebar | The groups are Dashboard · Setup · Front desk · Clinical · Billing · Review. The footer shows Dr. Asha Menon |
| 6 | Click **Sign out**. Sign in again, and on the code step tick **Keep me signed in on this device** before you enter the code | The tick box reads "No code here for 30 days. Only on a device you alone use." You're signed in |
| 7 | Sign out and sign in again with the password, in the same browser | There's no code step this time: the Dashboard opens straight after the password |
| 8 | Sign in from the private window (another device, as far as the app knows) | The code step is asked for, as usual |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-B03 Forgot password (clinic staff)
| # | Step | Expected result |
|---|---|---|
| 1 | Sign out, then click **Forgot password** on the clinic sign-in page and enter the owner's email | A neutral message says a link was sent if the account exists |
| 2 | Open the email link and set a new password that breaks a rule (for example no number) | The rule error shows and the password isn't saved |
| 3 | Set `Sunrise-Clinic-2026!` again (or a new valid password) and sign in | The password works, and the authenticator code is still asked for |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## C. Clinic setup (as the owner)

### TC-C01 Setup overview
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Clinic setup** | The Overview shows the "Setup checklist" with a count of steps done, and "Patient booking page is off" |
| 2 | Click each item in the checklist | Each one opens its own setup page |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C02 Clinic profile
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Clinic profile** | The details from the wizard are shown. Country: India |
| 2 | Upload the **JPG** as the logo | "The logo must be a PNG or SVG file." |
| 3 | Upload the **PNG** with **Add logo** | The logo shows, and the button becomes **Change logo** |
| 4 | Fill in "About the clinic" and save | "Saved: About the clinic." |
| 5 | Under Map location, type a latitude/longitude (12.9716 / 77.5946) and save | It's saved (used later by "Near me") |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C03 Hours & holidays
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Hours & holidays** | "These are suggested hours." Time zone: Asia/Kolkata |
| 2 | Set Monday's session 1 end to 08:00 and click **Save opening hours** | "Monday: 09:00–08:00 ends before it starts" |
| 3 | Set Monday's end back to 13:00, untick **Saturday** and save | "Saved: Monday, Tuesday, Wednesday and 4 more." |
| 4 | Add a holiday (a closed day next month) and a half day | "Clinic event added." Both are listed. Remove one: "Clinic event removed." |
| 5 | Go back to the Dashboard | The setup count has gone up. Next step: rooms & equipment |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C04 Rooms & equipment
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Rooms & equipment** | "Nothing added yet." Suggestions for your specialties are shown (for example + Dental chair 1, + Dental X-ray (RVG)) |
| 2 | Click **+ Dental chair 1** and **+ Dental X-ray (RVG)** | "… added." An added item disappears from the suggestions |
| 3 | Type `dental chair 1` and click **Add** | "There is already a room or equipment with this name" |
| 4 | Add `Physio room` as Room, and `Exercise gym` as Shared area | The capacity defaults to 4 for a shared area. Both appear as Available |
| 5 | Take Exercise gym out of service, first without a date, then until a date 5 days ahead | Without a date: "Choose the date it is back". With one: "Exercise gym is out of service until …" |
| 6 | Edit Dental chair 1 and rename it to `Dental chair A` | "Dental chair A saved." |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C05 Services & prices
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Services & prices** | "N services, N without a price". Each service without a price shows "No price" (prices are optional) |
| 2 | Click **Add prices**, fill in the prices (for example check-up 500, filling 1500, root canal 4500, physio session 800), leave one empty and click **Save prices** | "Saved: …". "N services, 1 without a price" |
| 3 | Open one service, change its length, and save | "…: saved length, price, tax, online booking." |
| 4 | Click **Add service** and save it empty | "Enter a name" only: the price is optional |
| 5 | Add `Night guard fitting` at 2000 | "Night guard fitting added." |
| 6 | Stop offering Night guard fitting | "Night guard fitting is no longer offered." Its row shows "Not offered" |
| 7 | Back on the Dashboard | Next step: staff invited (practitioner schedules count as done, because they follow the clinic hours) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C06 Payments
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Payments** | Online payments: "Not connected · cards, UPI, net banking". Currency: INR (from country) |
| 2 | Untick every way to pay at the clinic and save | "Choose at least one way to pay at the clinic" |
| 3 | Tick Cash, UPI, Card (POS machine) and Bank transfer, then save | "Saved: …" |
| 4 | *Local only:* connect the test gateway | "Connected · cards, UPI, net banking". **UAT:** connecting is refused: "Online payments aren't available yet…" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C07 Booking rules
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Booking rules** | The sections are Online booking, Deposit, Cancel and reschedule, Waiting list, Emergency booking and Others |
| 2 | *Local only:* turn on a deposit of ₹300 for Root canal (or for all services) and save | "Saved: Deposit…". **UAT:** deposits aren't offered because there's no gateway |
| 3 | Set "Free cancel until" to 24 hours and save | It's saved |
| 4 | Turn on the waiting list and save | It's saved |
| 5 | Turn on "Take emergency bookings online" with a window of Mon–Fri 12:00–13:00 and a fee of ₹500 | "Saved: Emergency booking…" |
| 6 | Turn on **Others** at 20 min | It's saved |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C08 Tax & invoices
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Tax & invoices** | Tax registration: Not registered (from the wizard) |
| 2 | Set the invoice number to `SUN-{YYYY}-0001` and remove the number part | "Include one running number, like {0001}" |
| 3 | Put the number part back and save | "Next: SUN-2026-0001" (the current year) |
| 4 | *Optional:* register for GST in the admin clinic page (TC-A08), add a GST 12% rate here, and tick "Prices include tax" | "GST 12% saved." "Saved: Prices include tax…" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C09 Forms & consent
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Forms & consent** | Starter forms are listed (Privacy notice, General intake, Dental procedure consent, Physiotherapy treatment consent) as **Draft** |
| 2 | Open **Privacy notice**, check "What the patient agrees to", and mark it **Ready** | "Privacy notice: saved." Its status is Ready |
| 3 | Mark **Dental procedure consent** as Ready | It's Ready |
| 4 | Create a new form `Physio assessment` with no questions and mark it ready | "Add at least one question before marking it ready" |
| 5 | Add Question 1 ("Where is the pain?", short text) and save it as ready | "Physio assessment added." |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-C10 Turn on online booking
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Clinic setup › Overview › Turn on online booking** | "Patient booking page is live". The button becomes **Turn off online booking** |
| 2 | In the private window, open `/clinic/sunrise-dental-physio/book` | It redirects to the patient booking for this clinic and lists the services |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## D. Staff & roles (as the owner)

### TC-D01 Invite a practitioner (2 steps)
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Staff & roles › Invite staff**, then **Next** with nothing filled in | "Enter their full name" and "Choose a role" |
| 2 | Enter Rahul Verma with the **owner's** email and choose **Practitioner** | No seat count is shown under the role. On **Next**: "Dr. Asha Menon already uses this email here." |
| 3 | Change it to Rahul's email, enter the mobile and click **Next** | Step 2: Practitioner profile. The display name is filled in |
| 4 | Set the display name `Dr. Rahul Verma` and specialty Physiotherapy. In Qualifications pick **BPT**, then type `Kinesio taping` and press Enter. Pick languages English, Hindi and Kannada | They appear as chips. Typing a specialty the clinic doesn't offer (for example "cardio") offers nothing |
| 5 | Click **Upload photo** and choose the **PDF**, then the **JPG**. Untick one service (for example Post-operative rehab) and click **Send invite** | The PDF: "Choose a JPG, PNG or WebP photo up to 2 MB." The JPG shows, with **Change photo**. On Send: "Enter the registration number" |
| 6 | Enter `KA-PT-2019-0412` and click **Send invite** | "Invite sent to rahul… and +91…" and "The link works once". There's a **Copy invite link** button |
| 7 | Open Rahul's profile from the staff list | It shows the display name, specialty, qualifications, reg. no., services and languages, the status **Invited**, and the photo you picked at the top |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D02 Practitioner working hours and leave
| # | Step | Expected result |
|---|---|---|
| 1 | On Rahul's profile, click **Working hours and leave** | "Working the clinic's opening hours." Sample slots are shown for a chosen service |
| 2 | Untick Saturday and click **Save hours** | "Saved: Monday, Tuesday, Wednesday and 4 more." |
| 3 | Click **Add leave or change a date**, enter a past date and click **Add** | "Start today or later" |
| 4 | Add leave from 10 to 12 days ahead with the note "Conference" | It's listed as Leave, Not bookable, Conference |
| 5 | Back on the profile | The hours line mentions the coming leave |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D03 Invite reception, nurse and manager
| # | Step | Expected result |
|---|---|---|
| 1 | Invite Anita Rao as **Reception** | It's a single step, with **Send invite** straight away. "Invite sent". "Their menu follows the Reception role." |
| 2 | Invite Meena Iyer as **Nurse** and Vikram Shah as **Clinic manager** | Both invites are sent |
| 3 | Back on the staff list | The sub-title says "1 active · 4 invited". No seat counts are shown |
| 4 | Click **Invite staff** and look at the roles | Every role can be chosen, with no "seats free" or "in use" note and no plan-limit message (cancel without sending) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D04 Staff list filters and resend
| # | Step | Expected result |
|---|---|---|
| 1 | Filter by role = Reception | Only Anita is shown |
| 2 | Search for `nobody` | "Nobody matches these filters." Click **Clear filters** to show everyone again |
| 3 | Click anywhere on Rahul's row | His profile opens |
| 4 | Click **Resend invite** on Anita's row | A status message confirms the invite was resent (Local: written to the dev outbox), and she gets a new email |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D05 Roles & permissions
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Roles & permissions** | 5 roles: Owner (Can't edit), Clinic manager, Practitioner, Reception, Nurse, each with a people count and its 2-step requirement |
| 2 | Edit **Reception**: set the discount limit to 15, set "Approve refunds" to Allowed, and save | "1 unsaved change" before saving, then "Saved: 2 changes." The changed rows are tagged |
| 3 | Click **Reset to default** and confirm | The discount limit is back to 5 and no rows are tagged |
| 4 | **Create role** with an empty name | "Enter a name for the role" |
| 5 | Create `Billing desk`, copied from Reception. Set "Book, reschedule, cancel" to Not allowed and save | "Billing desk was created with the permissions of Reception." "Saved: 1 change." |
| 6 | Delete the Billing desk role | "The Billing desk role was deleted." 5 roles are left |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D06 Staff accept their invites
**Window:** private (close and reopen it between people)

| # | Step | Expected result |
|---|---|---|
| 1 | Rahul opens his invite email and sets up his password and authenticator (same steps as TC-B01) | "You're all set" |
| 2 | Anita accepts her invite | 2-step is required for Reception, so the authenticator steps are shown |
| 3 | Meena (Nurse) accepts her invite. If the role allows, choose **Not now** for 2-step | The account is created. If 2-step is required for her role, she has to set it up |
| 4 | Vikram (Manager) accepts his invite | 2-step is required |
| 5 | Owner: refresh the staff list | All 5 people are Active |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D07 Each role sees only its own menu
| # | Step | Expected result |
|---|---|---|
| 1 | Sign in as **Anita (Reception)** | She lands on **Today**. She has no Clinic setup or Staff & roles. She has Patients, Calendar, Today and Invoices |
| 2 | As Anita, type `/clinic/sunrise-dental-physio/staff` in the address bar | The page is refused or redirected; staff details aren't shown |
| 3 | Sign in as **Rahul (Practitioner)** | He sees **My hours and leave** and **My visits**. Clinic setup isn't shown |
| 4 | Sign in as **Meena (Nurse)** | Today, Patients and the visit steps are available; billing approvals aren't |
| 5 | Sign in as **Vikram (Manager)** | He sees Dashboard, Clinic setup, Reports and Refund approvals |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D08 A practitioner keeps their own hours and leave
**Who:** Rahul (Practitioner), then the owner

| # | Step | Expected result |
|---|---|---|
| 1 | Sign in as Rahul and click **My hours and leave** | "My hours and leave", with his weekly hours (Saturday off, from TC-D02) and the Conference leave |
| 2 | Untick **Friday** and click **Save hours** | "Saved: Friday." Friday shows as off |
| 3 | Look above the date list | **Apply for leave** (it opens the Leave page: his leave goes for approval, see section O) and **Change hours on a date** |
| 4 | Click **Change hours on a date**. From and To: 20 days ahead, session `09:00`–`11:00`, note `Training`. Save | It's listed as Changed hours, 09:00–11:00 only, with the note. The dialog has no Leave option |
| 4a | Open the Training entry and click **Remove** | It's gone from the list |
| 5 | Tick **Friday** again and click **Save hours** | "Saved: Friday." |
| 6 | As Rahul, type `/clinic/sunrise-dental-physio/staff` in the address bar | Staff & roles isn't shown to him; he can only keep his own hours |
| 7 | As the owner, open Rahul › **Working hours and leave** | The same hours as Rahul saved, and the Conference leave |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D09 Who a nurse assists
**Who:** the owner. (What Meena then sees is checked in TC-E09, once patients are booked.)

| # | Step | Expected result |
|---|---|---|
| 1 | Open **Staff & roles** › Meena Iyer | An **Assists** card says "Every practitioner" (no one was ticked at the invite) |
| 2 | Click **Edit** under Assists | "Who they assist", with a tick box for each practitioner and "Leave all unticked if they assist every practitioner." |
| 3 | Tick **Rahul Verma** and save | "Saved who they assist." The card says "Rahul Verma" |
| 4 | Click **Edit**, untick Rahul and save | The card says "Every practitioner" again |
| 5 | Open Anita Rao (Reception) | There's no Assists card: only nurses assist practitioners |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D10 Practitioner profile and photo
**Who:** the owner. You need the JPG and the PDF test files

| # | Step | Expected result |
|---|---|---|
| 1 | Open Rahul Verma and click **Edit** on his practitioner profile | "Practitioner profile", with a **Photo** field: "JPG, PNG or WebP, up to 2 MB." |
| 2 | Click **Upload photo** and choose the **PDF** (pick "All files" in the file dialog if needed) | "The photo must be a JPG, PNG or WebP file." |
| 3 | Click **Upload photo** and choose the **JPG** | The photo shows, and the button now says **Change photo** |
| 4 | Change the languages (add Tamil) and click **Save profile** | Rahul's page opens with "Saved: …", and his photo is shown at the top |
| 5 | Private window: start a booking for a physiotherapy service | On the practitioner step, Dr. Rahul Verma shows his photo, not his initials |
| 6 | As the owner, open **Edit** again and click **Remove** next to the photo | His initials come back. (Upload it again if you want the photo for the rest of the run) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D11 Change a role
**Who:** the owner, with the authenticator app ready. Vikram is signed in, in another browser

| # | Step | Expected result |
|---|---|---|
| 1 | Open your own page (Dr. Asha Menon) | There's no **Change role** or **Deactivate** button; **Transfer ownership** is shown |
| 2 | Open Vikram Shah and click **Change role**. Choose **Reception** and click **Change role** with no reason | "Say why the role is changing" |
| 3 | Enter the reason "Role change test". Look below it | "Your 2-step code" is asked for: "Roles that run the clinic need the owner's confirmation with 2-step sign-in." |
| 4 | Enter the authenticator code and click **Change role** | "Vikram Shah is now Reception. It applies from their next action." |
| 5 | As Vikram, click anywhere in the menu | His menu is now Reception's: no Clinic setup, Reports or Refund approvals |
| 6 | As the owner, change Vikram back to **Clinic manager** with a reason and the code | "Vikram Shah is now Clinic manager. …" His menu is back to a manager's |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D12 Password reset and sign out everywhere
**Who:** the owner. Anita is signed in, in another browser

| # | Step | Expected result |
|---|---|---|
| 1 | Open Anita Rao | Under sign-in: "Signed in now: On 1 device" |
| 2 | Click **Send password reset** | "Password reset link sent to anita.sunrise@yopmail.com. It works for 1 hour." The email arrives |
| 3 | Open the link from the email in a private window | The page to set a new password opens. Close it without changing anything |
| 4 | Back on Anita's page, click **Sign out everywhere** | "Anita Rao was signed out on every device." Signed in now: "Not signed in" |
| 5 | As Anita, click anywhere | She's sent to the sign-in page, and can sign in again with her password |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D13 Deactivate and reactivate
**Who:** the owner. Anita is signed in, in another browser

| # | Step | Expected result |
|---|---|---|
| 1 | Open Anita Rao and click **Deactivate** | "Deactivate Anita Rao", with a reason list and "A security concern also clears their password and 2-step sign-in." |
| 2 | Click **Deactivate** without a reason | "Choose a reason" |
| 3 | Choose **Other** and leave the details empty | "Say why they are being deactivated" |
| 4 | Choose **On long leave** and click **Deactivate** | "Anita Rao was deactivated and signed out." A note: "Deactivated on … · On long leave. They can't sign in and don't use a seat. Their records stay." |
| 5 | As Anita, click anywhere, then try to sign in again | She's signed out, and signing in is refused |
| 6 | Owner: open the staff list | Anita shows as Deactivated |
| 7 | Open Anita and click **Reactivate** | "Anita Rao can sign in again." She can sign in as before |
| 8 | Open Dr. Rahul Verma and click **Deactivate** (don't finish) | An **Upcoming appointments** section lists any of his bookings, each with **Move** and **Cancel it**. **Deactivate** stays disabled until none are left. Go back without deactivating |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-D14 Copy an invite link, then cancel the invite
**Who:** the owner. Uses the "Cancelled-invite test" person from the test data

| # | Step | Expected result |
|---|---|---|
| 1 | Invite **Temp Tester** as **Reception** with temp.sunrise@yopmail.com and 98450 12350 | "Invite sent". The staff list shows Temp Tester as Invited |
| 2 | On the invite-sent page, click **Copy invite link** | "Link copied" |
| 3 | Paste the link in a private window | The invite page for Temp Tester opens. Don't accept it; close the window |
| 4 | Open Temp Tester and click **Cancel invite** | "Cancel the invite to Temp Tester?" "The link in their email stops working and they're removed from the staff list. You can invite them again later." |
| 5 | Confirm | "The invite to temp.sunrise@yopmail.com was cancelled." Temp Tester is gone from the list |
| 6 | Open the copied link again in a private window | "This invite link is no longer valid…" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## E. Front desk (as Anita, Reception)

### TC-E01 Register a patient
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Patients** | "No patients yet." |
| 2 | Click **Register patient**, then **Save patient** with nothing filled in | The form looks like the portal's "Your details" step (Patient details, Health questions, Reminders). "Enter the full name", "Choose the gender" and the other required fields are marked |
| 3 | Fill in Priya Sharma (full name), her DOB and mobile, choose Female, and type `Penicillin` in **Allergies** | The red marks go as each field is filled |
| 4 | Tick the privacy notice "accepted by the patient" and click **Save patient** | "Registered Priya Sharma · CDD-P-xxxxx." The record opens with the allergy in the header and the consent marked signed |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E02 Duplicate check and "Add as family"
| # | Step | Expected result |
|---|---|---|
| 1 | Register `P Sharma`, with the same DOB and mobile as Priya | "Possible duplicate. Priya Sharma, CDD-P-…", with **Open existing** |
| 2 | Click **Not the same, continue** | "Registered P Sharma" |
| 3 | Register `Riya Sharma`, with the same DOB and mobile, and click **Add as family** on the warning | The warning closes and Priya is picked as family. Saving gives "Registered Riya Sharma" |
| 4 | Open Priya's record › **Family** | Riya is listed |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E03 Self-registration link
| # | Step | Expected result |
|---|---|---|
| 1 | *Not testable by hand for now:* Register patient no longer has the "Or send a link" box (removed 2026-12-23, when the form was made like the portal's). Mark this case **Blocked** | |
| 2 | Private window: open the link from Ravi's email | "Your details" |
| 3 | Submit it empty | "Enter your first name" and similar errors |
| 4 | Enter Ravi Kumar with a DOB under 18 years | It's refused (an adult must register) |
| 5 | Enter an adult DOB and a mobile, then submit | "Thank you. Sunrise Dental & Physio has your details." |
| 6 | Desk: search for Ravi | His record exists |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E04 Find a patient and book from their record
| # | Step | Expected result |
|---|---|---|
| 1 | Type `priya` in the top-bar **Search patients** box | Priya Sharma is listed. Click her to open the record |
| 2 | Click **Book** | "Book appointment", with Priya already picked |
| 3 | Choose a dentistry service, a date 3 days ahead and the time **10:00** | "Available: Dr. Asha Menon free at 10:00." |
| 4 | Add the note "Sensitivity lower left" and click **Confirm booking** | "Booked: Priya Sharma, … 10:00 with Dr. Asha Menon. Ref CDD-…". **UAT:** the confirmation falls back to email, or shows that WhatsApp/SMS wasn't sent |
| 5 | Check the record | "Coming up" lists the booking. **Visits and notes** shows it as Scheduled |
| 6 | Try to book Priya again for the same time with the same practitioner | 10:00 isn't offered |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E05 A walk-in through the queue
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Today › + Walk-in**, search `Kiran` (register Kiran Patel first if needed), pick him and a service, then **Add walk-in** | "Walk-in added: Kiran Patel, now with …". His row shows Walk-in and Arrived |
| 2 | Click **Send in** | The status is In treatment |
| 3 | Click **Complete** | The status is Completed, and the "Completed" count goes up by 1 |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E06 Calendar: day view, move, cancel, no-show
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Calendar** | There's one column per practitioner (Dr. Asha Menon, Dr. Rahul Verma) |
| 2 | Click **Next day** 3 times and click Priya's 10:00 block | The side panel shows the note "Sensitivity lower left", with **Reschedule** and **Cancel** |
| 3 | Drag the block to 11:00 | The reschedule form opens with 11:00 picked |
| 4 | Confirm without a reason | A reason is required. Choose one and confirm: the booking moves to 11:00 |
| 5 | Book Kiran for a past time today (or wait until a booking's start time has passed). Open it and click **Mark no-show** | Its status is No-show |
| 6 | Open the moved booking and click **Cancel** with the reason "Patient asked", then **Cancel appointment** | The panel shows Cancelled and the block disappears. **Book Priya again** for 3 days ahead, because Section F doesn't need it |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E07 Calendar: week view
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Week** | 7 day columns (Mon–Sun), with today highlighted |
| 2 | Choose Practitioner = Dr. Asha Menon | The address contains `who=` and only her bookings are shown |
| 3 | Click a day's heading | That day opens in the day view |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E08 Patient documents
**Who:** the owner (sharing needs the records.share permission)

| # | Step | Expected result |
|---|---|---|
| 1 | Open Priya's record › **Documents and consent** | "No documents yet." |
| 2 | Upload the **.txt** file | "Upload a PDF, JPG, PNG or WebP file." |
| 3 | Upload the **PDF** with a title, and tick **Share with the patient** | It's listed and tagged "Shared" |
| 4 | Open it | The PDF opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-E09 Who the nurse sees
**Who:** the owner (normal window) and Meena (Nurse, a second browser)

| # | Step | Expected result |
|---|---|---|
| 1 | As the owner, open **Staff & roles** › Meena Iyer | An **Assists** card says "Every practitioner" (no one was ticked at the invite) |
| 2 | Sign in as Meena and open **Patients** | Priya Sharma (booked with Dr. Asha Menon) is listed |
| 3 | As the owner, on Meena's page click **Edit** under Assists. Tick only **Rahul Verma** and save | "Saved who they assist." The card says "Rahul Verma" |
| 4 | As Meena, reload **Patients** | Priya Sharma is no longer listed; opening her record isn't possible |
| 5 | As the owner, click **Edit**, untick everyone and save | The card says "Every practitioner" again |
| 6 | As Meena, reload **Patients** | Priya Sharma is listed again (needed for section G) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## F. Patient portal (private window, ideally at phone size)

### TC-F01 Find the clinic
| # | Step | Expected result |
|---|---|---|
| 1 | Open `/book` and type `Sunrise` in "Search by area, clinic or doctor" | The Sunrise card shows the next free time ("Next: …") |
| 2 | Click **Near me** and allow location | "Clinics near you, nearest first", with a "… km away" distance on the card (it needs the map location from TC-C02) |
| 3 | Turn Near me off | "Find your clinic", with no distances |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-F02 Book an appointment (no deposit)
| # | Step | Expected result |
|---|---|---|
| 1 | Click the Sunrise card | "Step 2 of 7 · Service". Prices are shown, and Others is last |
| 2 | Choose a dental check-up | "Step 3 of 7 · Practitioner". Click **Any available** |
| 3 | Go back, choose **Dr. Asha Menon** and pick the day Priya is booked (TC-E04, 3 days ahead) | 10:00 shows in red with a line through it, and clicking it does nothing. Under the times: "Times in red are already booked or held by someone else." Go back and choose **Any available** again |
| 4 | Pick a day 3 or more days ahead and a free time, then click **Hold … and continue** | "Step 5 of 7 · Details", with a timer "Time held for m:ss" |
| 5 | *Local only:* on the sign-in card, look at the mobile box, then open the country list | It starts on 🇮🇳 **+91** (the clinic's country) with a sample number. The list has every country, with a search box (try `971`) |
| 6 | Sign in. **UAT:** use the **email** box with `arjun.sunrise@yopmail.com`. Local: mobile (the code shows on screen) or email. Click **Send code**, enter the code and click **Continue** | "Who is this appointment for?" |
| 7 | Enter the full name and click **Confirm booking** with no DOB, gender or terms | "Enter the date of birth", "Choose the gender", "Agree to the clinic's terms to book" (all at once) |
| 8 | Fill them in and click **Confirm booking** | "You're booked", with the time and practitioner. A confirmation email arrives |
| 9 | Desk window: refresh **Calendar** for that day | The online booking shows. Today/Dashboard flags it as new online |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-F03 My bookings: fill a form, then cancel
| # | Step | Expected result |
|---|---|---|
| 1 | Click **View my bookings** | The booking says "for you", with "Forms to fill: Privacy notice" (and Dental procedure consent if it's due) |
| 2 | Open **Privacy notice** and click **Sign** without ticking | "Tick to agree" |
| 3 | Tick "I have read this and I agree.", type the full name and click **Sign** | "Privacy notice: done. Thank you." The form is no longer listed as to fill |
| 4 | Click **Cancel** on the booking | "Cancel this booking?" It says "There is no charge for cancelling." (the booking is more than 24 hours ahead) |
| 5 | Choose a reason and click **Cancel booking** | "Booking cancelled." The **Past** tab shows it as Cancelled |
| 6 | Book again (repeat TC-F02 quickly) and keep this booking | It's booked |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-F04 Book with a deposit (*Local only*)
| # | Step | Expected result |
|---|---|---|
| 1 | Book Root canal with Dr. Asha Menon and continue to the deposit | "Step 6 of 7 · Deposit": the total, the deposit and what's left to pay at the clinic |
| 2 | Click **Pay ₹300 securely › Decline payment** | "Payment didn't go through", with the hold timer still running |
| 3 | Click **Try again › Pay successfully** | "You're booked · Deposit paid" |
| 4 | Click **Receipt** | "Receipt RCP-…", with **Download PDF** |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-F05 Emergency and "Others" booking
| # | Step | Expected result |
|---|---|---|
| 1 | On the services step, choose the emergency option | It asks "What's the emergency?", only offers times inside the emergency window (12:00–13:00), and shows the fee |
| 2 | Go back and choose **Others** | "Which service do you need?" You type the service you need |
| 3 | Tick two services together | Step 3 shows "Service A + Service B", as one longer visit |

You don't need to finish these bookings.

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-F06 Profile & family
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Profile** | Arjun Nair |
| 2 | Edit the profile and clear the date of birth | It's required and isn't saved |
| 3 | Click **Add family member**: Aarav Nair, 02-03-2016, Male, **Save** | Aarav is listed as Child |
| 4 | Open "Consents I've given" | Privacy notice is listed |
| 5 | Start a booking and look at "Who is this appointment for?" | Aarav can be chosen |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-F07 Waiting list
**Who:** Arjun (private window) and Anita at the desk (normal window). Needs the waiting list on (TC-C07) and the "Waiting-list offer" message on in **Messages**

| # | Step | Expected result |
|---|---|---|
| 1 | As Arjun, start a booking for a dental check-up with **Dr. Asha Menon** and go to the time step | Below the times: "No time that works?" with a **Join waiting list** button |
| 2 | Click **Join waiting list** | The card turns green: "You're on the waiting list", with a link to My bookings |
| 3 | Open **My bookings** | A **Waiting list** section lists the check-up with a "Waiting" badge and a **Leave** button |
| 4 | Desk window: open **Today** | The Waiting list card shows Arjun Nair, "Waiting since today", the service and practitioner, and an **Offer slot** button. The Dashboard's Waiting list tile counts 1 |
| 5 | Click **Offer slot** | Local: "Offered Arjun Nair <day, time> by WhatsApp/SMS." His card turns green: "Offered · N min left". **UAT:** WhatsApp/SMS aren't connected, so it says "The offer couldn't be sent on any of the patient's channels. Call them instead: <day, time> is free." Skip steps 6 and 7 on UAT |
| 6 | *Local only:* as Arjun, reload **My bookings** | The entry is green with "Time free now", the offered time, "N min left", and **Book this time** / **Not this time** |
| 7 | *Local only:* click **Book this time** | The booking appears under Upcoming, and the entry leaves the waiting list. (**Not this time** instead says "Offer turned down. You stay on the waiting list.") |
| 8 | On UAT, or if you didn't book: click **Leave** | The entry is removed; the desk's list no longer shows him after a refresh |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## G. In-clinic visit, the 8 steps (owner as practitioner, Meena as nurse)

**Prep (desk):** book Arjun Nair for **today**, at the next free time, with Dr. Asha Menon, on a dental service.

### TC-G01 Visit steps map
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Visit steps map** | "In-clinic visit", with 8 steps: Check-in, Consultation, Treatment plan, Procedures, Invoice, Payment, Receipt, Follow-up |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G02 Step 1: Check-in (Reception)
| # | Step | Expected result |
|---|---|---|
| 1 | Click **Today › Open visit: Arjun Nair** | "Confirm identity". Check-in is the open step. Forms due show **Fill now** |
| 2 | Click **Check in: mark Arrived** without ticking | "Confirm the patient's name, date of birth and mobile" |
| 3 | Tick the identity box, add the note "Nervous about needles" and check in | "Arjun Nair is checked in." Consultation opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G03 Step 2: Consultation (Nurse, then Practitioner)
| # | Step | Expected result |
|---|---|---|
| 1 | As Meena (Nurse), open the visit and enter a pulse | She can record vitals; she can't sign the visit |
| 2 | As the owner, fill in the chief complaint, findings and clinical notes. Enter BP `12` and click **Next: treatment plan** | "Enter as 120/80" |
| 3 | Fix the BP to `120/80`, add a diagnosis, click **+ Add medicine** (Amoxicillin 500 mg) and click **Next: treatment plan** | The Treatment plan step opens |
| 4 | Leave the page mid-way and come back | What you typed is still there (draft auto-save) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G04 Step 3: Treatment plan
| # | Step | Expected result |
|---|---|---|
| 1 | Click **+ Add procedure** (Root canal, tooth 46, tick **Do today**). Click **+ Add stage** and add a second procedure (Filling) | The plan total adds up |
| 2 | Click **Save plan** | "Plan saved." |
| 3 | Click **Print estimate** | The print view opens |
| 4 | Click **Send estimate** (by email) | A sent confirmation. Arjun gets the email |
| 5 | Click **Record acceptance**, tick Verbal consent and confirm | "Acceptance recorded." The plan shows Accepted |
| 6 | Click **Next: procedures** | Procedures opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G05 Step 4: Procedures and signing
| # | Step | Expected result |
|---|---|---|
| 1 | Check the list | "Done: Root canal" is ticked and the Filling isn't |
| 2 | Tick **Consent on file** | "To billing: 1 item" |
| 3 | Click **Sign & complete visit** | "Signed. The visit is completed and ready to bill." The header says Completed |
| 4 | Try to change the signed notes | They're locked. Only an **addendum** can be added; add one |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G06 Step 5: Invoice
| # | Step | Expected result |
|---|---|---|
| 1 | As Anita (Reception), give a 20% discount (above her 5% limit) | It asks for a manager's approval code. Have the owner or Vikram enter their 2-step code, or lower the discount to 5% |
| 2 | Check the totals | Local, with a deposit: the deposit is deducted. Note the **To collect** amount |
| 3 | Click **Issue invoice and take payment** | "Invoice SUN-2026-0001 issued." Payment opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G07 Step 6: Payment (part payment)
| # | Step | Expected result |
|---|---|---|
| 1 | Amount 1: Cash 1000. Click **+ Add another method** | Amount 2 is filled with the rest |
| 2 | Choose UPI for Amount 2, change it to 1000 (leave a balance), and click **Record …** without a UTR | "Enter the UTR" |
| 3 | Enter UTR `UTR998877` and record | "Payment recorded. Receipt RCP-2026-0001." There's still a balance due |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G08 Steps 7 and 8: Receipt and follow-up
| # | Step | Expected result |
|---|---|---|
| 1 | Check the receipt card | It lists Cash, and UPI with UTR998877, and the balance due |
| 2 | Click **Send by email** | "Sent to arjun.sunrise@yopmail.com." The email arrives |
| 3 | Click **Next: follow-up** | "Next in the treatment plan: Filling". "Remind to book later" is ticked |
| 4 | Click **Save and close visit** | "The visit is closed." All 8 steps are ticked |
| 5 | Open Today | Arjun is listed under "Follow-ups to book" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G09 Practitioner lists
| # | Step | Expected result |
|---|---|---|
| 1 | As the owner (or Rahul for his own patients), open **My visits** | Today's patients, with counts (to see / waiting / done), alerts and the diagnosis |
| 2 | Open **Treatment plans** | Arjun's plan shows "1 of 2" done, Accepted and the totals |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-G10 Share the visit summary with the patient
| # | Step | Expected result |
|---|---|---|
| 1 | Open Arjun's record › Visits and notes, then **Share a visit summary with the patient** | It's shared |
| 2 | Try to share a **Restricted note** | "A restricted note isn't shared" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## H. Patient bills and records (portal, as Arjun)

### TC-H01 Bills & records
| # | Step | Expected result |
|---|---|---|
| 1 | Open **My › Bills** | The visit bill shows the amount due, and the total due at the top |
| 2 | Open the receipt | It matches RCP-2026-0001 (Cash and UPI) |
| 3 | Open the treatment plan, tick "I agree to the procedure." and click **Accept plan** | "You accepted "…". Sunrise Dental & Physio will book the next steps with you." |
| 4 | Look under "Shared by the clinic" | The shared PDF (if it was Arjun's), the visit summary and the signed forms are listed |
| 5 | *Local only:* pay the balance online with the test gateway | "Payment received…". The bill shows Paid in full. **UAT:** online pay isn't available; there's an **Ask clinic** link instead |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## I. Billing (desk and owner)

### TC-I01 Invoices list and an invoice outside a visit
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Invoices** | SUN-2026-0001 shows as part paid or owing |
| 2 | Click **Owing**, then **All** | The filter works |
| 3 | From Kiran Patel's record, click **New invoice**, add 2 lines, remove one and issue it | The next number is SUN-2026-0002. The removed line isn't billed |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-I02 Refund: requested by Reception, approved by the Owner
| # | Step | Expected result |
|---|---|---|
| 1 | As Anita, click **Refund or credit SUN-2026-0001**, choose the Cash 1000 payment and amount 100, then **Submit for approval** without a reason | "Choose a reason" |
| 2 | Choose Billing error, add a note, choose **Cash** and submit | "CN-0001 sent for approval." "1 waiting for approval" |
| 3 | As the owner, open **Refund approvals › Approve CN-0001** and enter `000000` | "That code didn't work. Codes change every 30 seconds." |
| 4 | Enter the real code | "CN-0001 approved." "Approved · to pay out" |
| 5 | Click **Pay out CN-0001**, enter reference RF-0012 and click **Paid out** | "CN-0001 paid out." "Refunded · recorded offline" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-I03 Daily collections and closing the day
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Collections** | "Daily collections" shows Cash net of the refund and UPI, plus "Unreconciled N" |
| 2 | Click **Close the day** and enter a counted cash figure | "Reconcile or flag the … payments recorded offline first." |
| 3 | Cancel, tick **Select all** and click **Mark selected reconciled** | "N payments marked reconciled." |
| 4 | Close the day with cash counted ₹50 less than expected | "Day closed. Cash short by ₹50." "…was closed by Dr. Asha Menon" |
| 5 | Try to record another desk payment for today | It's blocked because the day is closed |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## J. Messages

### TC-J01 Message settings and the log
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Messages** | Channels are shown (Local: WhatsApp "Test mode". **UAT:** WhatsApp/SMS not connected) |
| 2 | Change the "Intake form request" channel to Email, set quiet hours, and save | "Messages saved." |
| 3 | Click **Edit wording** on "Reminder 24 hours before", change the text and check **Preview** | The preview fills in the real patient name and time. "Reminder 24 hours before: wording saved." |
| 4 | Open the log and click **Failed only** | **UAT:** WhatsApp/SMS sends show as Failed. Local: messages that were logged |
| 5 | Click **Retry** on a failed message | It's sent again by the next channel (for example email), marked "sent again by …" |
| 6 | Open Priya's record › **Messages** | Her booking confirmation is listed |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## K. Dashboard, reports, audit

### TC-K01 Dashboard
| # | Step | Expected result |
|---|---|---|
| 1 | As the owner, click **Dashboard** | The setup banner is gone (setup is complete), and 4 charts show today's activity |
| 2 | Click **Open reports** | Reports opens |
| 3 | Click **Alerts** in the header | It lists items that need action (for example the new online booking) |
| 4 | Look above **Overview** | Five tiles: **Today**, **Next 7 days**, **Patients** (with "+N new this month"), **Waiting list** and **Unpaid bills** (the amount and how many invoices). The figures match Today, Calendar, Patients and Invoices |
| 5 | Click the **Unpaid bills** tile, then go back and click **Next 7 days** | They open Invoices and Calendar |
| 6 | Look at the **Emergency booking** card | A red **On** badge, with "Patients can book emergency visits online · Mon–Fri 12:00–13:00 · … · ₹500" (from TC-C07) |
| 7 | Click the switch to turn it off | The badge says **Off**: "Patients can only book regular visits online." In the private window, the services step no longer offers an emergency visit |
| 8 | Click **Edit times** | Clinic setup › Booking rules opens (its Emergency booking section has the times, length and fee) |
| 9 | Back on the Dashboard, turn the switch on again | The badge says **On**, and the emergency option is back on the booking page |
| 10 | Sign in as Anita (Reception) | She lands on Today and has no Dashboard. As Rahul (Practitioner): the tiles say "Your patients" and count only his own figures, and there's no switch on the Emergency card |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-K02 Reports
| # | Step | Expected result |
|---|---|---|
| 1 | Open each tab: Overview, Appointments, No-shows, Daily collections, Receivables, Practitioner revenue, Service mix | Each one has figures that match what you did. For example: 1 no-show (TC-E06); collections Cash 1000 − 100, UPI 1000; Arjun's balance under Receivables |
| 2 | Choose Date range = custom and set From and To | The figures update |
| 3 | Filter by practitioner = Dr. Rahul Verma | His figures only |
| 4 | Click **Export CSV** and **Export PDF** | The CSV downloads with the same rows, and the print dialog opens |
| 5 | Sign in as Rahul and open Reports (if his role has reports) | He only sees his own figures |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-K03 Audit & data
| # | Step | Expected result |
|---|---|---|
| 1 | Open **Audit & data** | The trail lists Signed in, Patient registered, invoice, refund and other events, each with who did it and when |
| 2 | Filter by Area, and by a person | The list narrows |
| 3 | Export the log | It downloads, and "Audit log exported" now appears in the trail |
| 4 | Set "Sign out after inactivity" to 15 min and choose a retention period, then save | "Settings saved." |
| 5 | Portal (Arjun): Profile › **Request closure** | It's requested. The portal offers **Keep account** |
| 6 | Clinic: "Patient data requests (1)": Arjun Nair · close account. Enter "What was done" and mark it handled | "Request marked handled." |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## L. Security and edge cases

### TC-L01 Lockout after wrong passwords
| # | Step | Expected result |
|---|---|---|
| 1 | Clinic sign-in as Meena: enter a wrong password 5 times | The countdown goes 4, 3, 2, 1 tries left, then a lockout message (15 min) |
| 2 | Enter the right password during the lockout | It's still refused |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-L02 Idle sign-out and sign-out
| # | Step | Expected result |
|---|---|---|
| 1 | Leave a staff session idle longer than the setting (15 min), then click something | You're sent to sign-in with an idle notice |
| 2 | Click **Sign out**, then open `/clinic/sunrise-dental-physio/setup/rooms` | It goes to the sign-in page |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-L03 Wrong addresses and the patient hold timer
| # | Step | Expected result |
|---|---|---|
| 1 | Open `/clinic/no-such-clinic` | It says the clinic doesn't exist |
| 2 | Portal: hold a time and wait for the timer to run out | The hold ends and you must pick a time again. The time is free again for others |
| 3 | Turn online booking off (TC-C10) and open the booking page | It says to call the clinic. Turn booking back on |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-L04 Phone layout
| # | Step | Expected result |
|---|---|---|
| 1 | Use the browser's device mode at 390 × 844 for: admin sign-in, clinic sign-in, Dashboard, Staff list, the invite page, every booking step and My bookings | None of these pages scrolls sideways. On a phone, the booking **Hold** button sticks to the bottom |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## N. Team and tasks (run before M)

**Who:** Rahul (Practitioner), Meena (Nurse, a second browser), Anita (Reception) and the owner. Meena assists every practitioner (TC-E09 step 5 put that back), so she is on Rahul's team without being added.

### TC-N01 Who may give tasks
| # | Step | Expected result |
|---|---|---|
| 1 | As the owner, open **Staff & roles** › **Roles & permissions** › Practitioner | A **Team and tasks** group has **Give tasks** set to "To their team" |
| 2 | Look at Reception, Nurse / assistant and Clinic manager | Reception and Nurse: "To their team". Clinic manager: "To anyone". The owner always has "To anyone" |
| 3 | In the sidebar of each of the four people | **Tasks** shows under Front desk for everyone |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-N02 Rahul's team
| # | Step | Expected result |
|---|---|---|
| 1 | Sign in as Rahul, open **Tasks** › **My team** | "1 person on your team.": Meena Iyer · Nurse / assistant · assists you · None open |
| 2 | Click **Edit team** | Meena is ticked and greyed out ("assists you"). Everyone else on the staff is listed unticked |
| 3 | Tick **Anita Rao** and click **Save team** | "Team saved." Anita is listed too |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-N03 Give a medication course
| # | Step | Expected result |
|---|---|---|
| 1 | As Rahul, click **Give a task**, then **Give task** with nothing filled in | "Choose who does it" and "Say what needs doing" |
| 2 | Who does it: **Meena Iyer**. What to do: `Give Paracetamol 500 mg by mouth`. Patient: type `priya` and pick Priya Sharma. Instructions: `After food. Skip if temperature is below 37.5 °C and note it.` | The patient shows as picked, with **Change** |
| 3 | Leave **Starts** empty | The time boxes are disabled. "No date: the task stays open until it's done." |
| 4 | Set **Starts** to tomorrow, enter time `08:00`, click **Add a time** twice and enter `14:00` and `20:00`. Set **For how many days** to `2` | "Makes 6 tasks, one for each time and day; each is marked done on its own." The button reads **Give 6 tasks** |
| 5 | Click **Give 6 tasks** | "6 tasks given to Meena Iyer." |
| 6 | Click **Given by me (6)** | Six rows, soonest first (tomorrow 08:00 first), each showing "Patient: Priya Sharma", the instructions and "For Meena Iyer" |
| 7 | Give another: who does it **Meena**, what to do `Check Priya's blood pressure`, Starts **today**, time a few minutes **earlier** than now | "Task given to Meena Iyer." It shows **Overdue** in red |
| 8 | Open Priya's record › **Tasks** | "6 open" (the blood pressure task had no patient picked). Her tasks are listed without the "Patient:" line. **Give a task** here opens with Priya already picked (cancel it) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-N04 The nurse does the tasks
| # | Step | Expected result |
|---|---|---|
| 1 | Sign in as Meena (second browser) and click **Alerts** | "1 overdue task" is listed. Clicking it opens Tasks |
| 2 | Open **Tasks** › **For me** | "7 open tasks for you · 1 overdue". Each row says "From Rahul Verma". There's **Mark done** but no **Change** or **Cancel** |
| 3 | On the blood pressure task, click **Mark done**, enter the note `BP 120/80` and click **Mark done** | "Marked done." It leaves the Open list, and the overdue alert is gone |
| 4 | Click **Done** | The task shows **Done**, the time it was done, and "“BP 120/80”" |
| 5 | Click **Reopen**, then mark it done again | "Task reopened.", then it's done again |
| 6 | Mark the first Paracetamol dose done with the note `Given at 08:05` | "Marked done." |
| 7 | Click **Give a task** and open **Who does it** | Only "Me (Meena Iyer)": a nurse's team is only the people she adds herself |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-N05 Rahul tracks, changes and stops the course
| # | Step | Expected result |
|---|---|---|
| 1 | As Rahul, open **Tasks** › **My team** | Meena: "5 open". Clicking it shows only her open tasks, with a chip to show everyone again |
| 2 | **Given by me** › **Done** | The two done tasks, each with when it was done and Meena's note |
| 3 | On tomorrow's 14:00 dose click **Change**, set the time to `15:00` and save | "Task changed." It now shows 15:00 |
| 4 | On the day-2 08:00 dose click **Cancel** | "Cancel this task?" with "Also cancel the 2 later ones given with it" |
| 5 | Tick it and click **Cancel task** | "3 tasks cancelled." Only tomorrow's 15:00 and 20:00 doses stay open |
| 6 | Give Anita a task with no date: `Call Priya about her X-ray report` | "Task given to Anita Rao." It shows "No due time" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-N06 Everyone's tasks, a role without tasks, and the audit trail
| # | Step | Expected result |
|---|---|---|
| 1 | As the owner, open **Tasks** › **Everyone** | Every open task in the clinic, with who it's for and who gave it |
| 2 | **Staff & roles** › **Roles & permissions** › Reception: set **Give tasks** to **Not allowed** and save | Saved |
| 3 | As Anita, reload **Tasks** | No **Give a task** button and no My team tab. Her X-ray call is listed. **Mark done** works |
| 3a | As Anita, open Priya's record › **Tasks** | "None open": reception sees only the tasks given to or by her, and Meena's doses for Priya aren't listed |
| 4 | Set Reception back to **To their team** | Saved |
| 5 | As the owner, open **Audit & data** and filter Area = **Team and tasks** | "Task given" (6 tasks, to Meena Iyer, patient Priya Sharma), "Task done", "Task reopened", "Task changed", "Task cancelled", "Team changed" (Added Anita Rao) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## O. Leave (run after N, before M)

**Who:** the owner, Rahul (Practitioner), Anita (Reception), Meena (Nurse) and Vikram (Clinic manager). Use a second browser or a private window for the second person.
**Dates:** **D1–D3** = next Monday to Wednesday, **D4** = next Thursday. If they fall in next year, the Leave page shows that year's allowance under its own heading ("In 2027"), because leave counts in the year it starts.
**Rules being tested:** everyone applies on the Leave page. Only approved leave blocks bookings. A manager is anyone whose role has Clinic setup, staff and roles (the owner and Vikram). The owner's own leave needs no approval. Since TC-N02, Rahul is Anita's team lead. If D1–D3 overlaps Rahul's Conference leave (TC-D02), use the week after.

### TC-O01 Leave types and who approves
| # | Step | Expected result |
|---|---|---|
| 1 | As the owner, look at the sidebar | **Leave** shows under Front desk, after Tasks |
| 2 | Open **Leave** | Annual leave 12 of 12 days left, Sick leave 6 of 6, Unpaid leave "0 taken · no limit". Buttons **Leave settings** and **Apply for leave** |
| 3 | Click **Leave settings** | Types of leave: Annual leave 12, Sick leave 6, Unpaid leave empty ("No limit"). Who approves: Clinic manager, Practitioner, Reception and Nurse / assistant, each "A manager" |
| 4 | Set Annual leave to `15`. Set Reception to **Their team lead, then a manager**. Click **Save** | "Leave settings saved." |
| 5 | Sign in as Anita, then as Meena, and open **Leave** in each | **Leave settings** isn't shown to them. Annual leave shows 15 of 15 days left |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-O02 Rahul applies (one level: a manager)
| # | Step | Expected result |
|---|---|---|
| 1 | As Rahul, open **My hours and leave** | **Apply for leave** and **Change hours on a date** (TC-D08) |
| 2 | Click **Apply for leave** | The Leave page opens |
| 3 | Click **Apply for leave**. Type **Sick leave · 6 days left**, From D1, To 9 days after D1. Click **Send request** | "That’s 8 working days; 6 days of sick leave left this year" (fewer days if a clinic holiday falls in that range). Nothing is sent. (With D1 next year, the message says "left in 2027") |
| 4 | Change the type to **Annual leave**, To = D3, note `Family wedding in Mysuru`. Click **Send request** | "Leave requested. It’s waiting for a manager." The row shows Annual leave, 3 days, **Waiting · A manager**. Annual leave: "12 of 15 days left · 3 waiting" |
| 5 | Apply again for D2 alone | "Overlaps … (leave waiting for approval)" |
| 6 | Open **My hours and leave** | The D1–D3 request shows "Waiting for approval" and "Bookable until approved", with a link to the Leave page instead of Edit |
| 7 | Open asha.sunrise and vikram.sunrise on yopmail | Each has "Leave request from Rahul Verma" with the dates, the note and **Review the request**. Anita and Meena get nothing |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-O03 Anita applies (two levels: team lead, then a manager)
| # | Step | Expected result |
|---|---|---|
| 1 | As Anita, open **Leave** › **Apply for leave**. Type Annual leave, From and To = D4, note `Bank work`. Send | "Leave requested. It’s waiting for your team lead." The row shows **Waiting · Team lead: Rahul Verma** |
| 2 | Open rahul.sunrise on yopmail | "Leave request from Anita Rao". The owner and Vikram don't get this one yet |
| 3 | As Rahul, click **Alerts** | "1 leave request to approve". Clicking it opens Leave |
| 4 | Look at **To approve** | Anita Rao · Annual leave, D4, 1 working day, "“Bank work”". Checks: "Nobody else is off on these days" and "Annual leave: 0 taken, 1 waiting (this one included), 14 days left of 15". His own request isn't in the list |
| 5 | Click **Approve**, note `Fine by me`, then **Approve** | "Approved. It now goes to a manager." It leaves his list. Anita's row now reads **Waiting · A manager** |
| 6 | Open asha.sunrise and vikram.sunrise on yopmail | "Leave request from Anita Rao": "Anita Rao's leave needs your approval" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-O04 Vikram checks and decides
| # | Step | Expected result |
|---|---|---|
| 1 | As Vikram, open **Leave** | "2 requests waiting for you". Rahul's and Anita's are listed |
| 2 | Look at Rahul's request | Checks: "Nobody else is off on these days", the patients booked with Rahul on D1–D3 (or "No patients booked with them on these days"), and "Annual leave: 0 taken, 3 waiting (this one included), 12 days left of 15" |
| 3 | Look at Anita's request | "Approved by Rahul Verma (team lead): Fine by me" |
| 4 | On Anita's request click **Turn down**, then **Turn down** with the reason empty | "Say why, so they can plan around it" |
| 5 | Reason `Two people already off on Thursday`. Click **Turn down** | "Turned down Anita Rao's leave." |
| 6 | On Rahul's request click **Approve**, then **Approve** | "Approved Rahul Verma's leave." If patients were booked with him, "Booked while they’re away: move or hand these to a colleague" lists them |
| 7 | Look at **Off in the next 30 days** | Rahul Verma, D1–D3 (and the Conference leave from TC-D02 if it's still within 30 days) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-O05 What each person sees after the decision
| # | Step | Expected result |
|---|---|---|
| 1 | Open rahul.sunrise and anita.sunrise on yopmail | Rahul: "Your leave is approved". Anita: "Your leave request was turned down", with Vikram's reason |
| 2 | As Rahul, open **Leave** | D1–D3 **Approved**. Annual leave: "12 of 15 days left" |
| 3 | As Anita, open **Leave** | D4 **Turned down**, with "Vikram Shah: Two people already off on Thursday". Annual leave is back to 15 of 15 |
| 4 | As Anita, open **Calendar** or **New booking** for Rahul on D2 | No free times for Rahul that day. Before approval it was bookable |
| 5 | As Rahul, open **My hours and leave** | D1–D3 shows as Leave, Not bookable |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-O06 Cancelling, the owner's own leave, and the audit trail
| # | Step | Expected result |
|---|---|---|
| 1 | As Rahul, on **Leave**, click **Cancel** on D1–D3 | "Leave cancelled. Those days are bookable again." The row shows **Cancelled**; Annual leave is back to 15 of 15 |
| 2 | As the owner, open **Leave** › **Apply for leave** | "As the owner, your leave is added straight away." The button reads **Add leave** |
| 3 | Sick leave, From and To = D4. Click **Add leave** | "Leave added." The row shows **Approved** at once. Vikram's To approve stays empty |
| 4 | Cancel the owner's D4 leave | "Leave cancelled. Those days are bookable again." |
| 5 | Open **Audit & data**, filter Area = **Staff and permissions** | "Leave requested" (Rahul, Anita, and the owner's with "no approval needed"), "Leave approved by team lead" (Anita, note Fine by me), "Leave turned down", "Leave approved", "Leave cancelled" |
| 6 | Filter Area = **Settings** | "Settings changed": "Leave: Annual leave: 15 days, Reception: team lead, then a manager" |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## M. Admin wrap-up

### TC-M01 Suspend and reactivate the clinic
| # | Step | Expected result |
|---|---|---|
| 1 | Admin: on the clinic page, click **Suspend clinic** and confirm | The clinic is Suspended. Staff who are signed in are signed out on their next action |
| 2 | Clinic sign-in as Anita | It's refused because the clinic is suspended |
| 3 | Click **Reactivate** | Staff can sign in again |
| 4 | Clinic page › **Activity log** | The suspend and reactivate entries are listed |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-M02 System health
| # | Step | Expected result |
|---|---|---|
| 1 | Open **System health** | The database, email, SMS/WhatsApp and backup status are shown accurately (**UAT:** SMS/WhatsApp not connected; the last backup time is shown) |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

### TC-M03 Delete the test clinic (optional, cannot be undone)
Do this only when you no longer need the test data.

| # | Step | Expected result |
|---|---|---|
| 1 | Clinic page › **Delete**, typing the wrong workspace name | **Delete clinic permanently** stays disabled |
| 2 | Type `sunrise-dental-physio` and delete | "Sunrise Dental & Physio was deleted." It's gone from the list, and `/clinic/sunrise-dental-physio` no longer opens |

> **Result:** ☐ Pass ☐ Fail ☐ Blocked · Notes:

---

## Run summary

| Section | Cases | Pass | Fail | Blocked |
|---|---|---|---|---|
| A. Platform admin | 8 | | | |
| B. Owner onboarding | 3 | | | |
| C. Clinic setup | 10 | | | |
| D. Staff & roles | 14 | | | |
| E. Front desk | 9 | | | |
| F. Patient portal | 7 | | | |
| G. Visit (8 steps) | 10 | | | |
| H. Patient bills | 1 | | | |
| I. Billing | 3 | | | |
| J. Messages | 1 | | | |
| K. Dashboard, reports, audit | 3 | | | |
| L. Security and edge cases | 4 | | | |
| M. Admin wrap-up | 3 | | | |
| N. Team and tasks | 6 | | | |
| O. Leave | 6 | | | |
| **Total** | **88** | | | |

Tested by: ________ · Environment: Local / UAT · Build (commit): ________ · Date: ________

## Defect log

| ID | Test case / step | What happened | What was expected | Screenshot | Severity (High/Med/Low) |
|---|---|---|---|---|---|
| D-01 | | | | | |
| D-02 | | | | | |
| D-03 | | | | | |
