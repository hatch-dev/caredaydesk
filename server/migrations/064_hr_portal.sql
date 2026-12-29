-- The HR portal. An employee is a clinic_users row, as everywhere else: what HR keeps about them is beside it, one row
-- each. Departments and job titles (045), leave requests (044), attendance (060) and holidays are the existing tables.

-- Two more system roles: HR, and staff without a part of the app of their own (drivers, cleaners, security).
ALTER TABLE clinic_users DROP CONSTRAINT IF EXISTS clinic_users_role_check;
ALTER TABLE clinic_users ADD CONSTRAINT clinic_users_role_check
  CHECK (role IN ('owner', 'manager', 'admin', 'reception', 'practitioner', 'nurse', 'lab', 'pharmacy', 'finance', 'hr', 'staff') OR role ~ '^c_[0-9a-f]{10}$');

-- ---------------------------------------------------------------- employees
CREATE TABLE IF NOT EXISTS hr_employees (
  clinic_user_id    uuid PRIMARY KEY REFERENCES clinic_users(id) ON DELETE CASCADE,
  clinic_id         uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  employee_no       text NOT NULL,
  joined_on         date,
  employment_type   text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'intern', 'visiting')),
  -- Someone who left is a deactivated account; it isn't kept twice.
  employment_status text NOT NULL DEFAULT 'confirmed' CHECK (employment_status IN ('probation', 'confirmed', 'notice')),
  probation_ends    date,
  last_day          date,
  reports_to        uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  birth_date        date,
  address           text NOT NULL DEFAULT '',
  emergency_name    text NOT NULL DEFAULT '',
  emergency_phone   text NOT NULL DEFAULT '',
  -- Bank account and tax number, encrypted (lib/crypto.js). Shown only to payroll and the person.
  private_enc       text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, employee_no)
);

CREATE TABLE IF NOT EXISTS hr_documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  name           text NOT NULL,
  file           jsonb NOT NULL,        -- as expenses.file: { fileName, mime, size, storageKey, iv, authTag, sha256 }
  expires_on     date,
  hr_only        boolean NOT NULL DEFAULT false,
  uploaded_by    uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_documents_person ON hr_documents (clinic_user_id);
CREATE INDEX IF NOT EXISTS hr_documents_expiry ON hr_documents (clinic_id, expires_on) WHERE expires_on IS NOT NULL;

CREATE TABLE IF NOT EXISTS hr_onboarding (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  position       integer NOT NULL DEFAULT 0,
  title          text NOT NULL,
  -- Who does it: HR, or the new person themselves.
  by_employee    boolean NOT NULL DEFAULT false,
  done_at        timestamptz,
  done_by        uuid REFERENCES clinic_users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS hr_onboarding_person ON hr_onboarding (clinic_user_id);

-- ---------------------------------------------------------------- shifts
CREATE TABLE IF NOT EXISTS hr_shifts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name        text NOT NULL,
  starts      text NOT NULL,
  ends        text NOT NULL,           -- not after starts: it ends the next morning
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_shifts_name ON hr_shifts (clinic_id, lower(name)) WHERE archived_at IS NULL;

-- One day planned for one person, in place of their usual hours. Its times are kept, so changing a shift later doesn't
-- change the days already planned. No sessions: a day off.
CREATE TABLE IF NOT EXISTS hr_rota (
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  day            date NOT NULL,
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  shift_id       uuid REFERENCES hr_shifts(id) ON DELETE SET NULL,
  sessions       jsonb NOT NULL DEFAULT '[]',
  updated_by     uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_user_id, day)
);
CREATE INDEX IF NOT EXISTS hr_rota_clinic ON hr_rota (clinic_id, day);

CREATE TABLE IF NOT EXISTS hr_shift_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  day            date NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('shift', 'off', 'swap')),
  shift_id       uuid REFERENCES hr_shifts(id) ON DELETE CASCADE,
  swap_with      uuid REFERENCES clinic_users(id) ON DELETE CASCADE,
  reason         text NOT NULL,
  -- A swap is agreed by the colleague first.
  status         text NOT NULL DEFAULT 'waiting' CHECK (status IN ('colleague', 'waiting', 'approved', 'declined', 'withdrawn')),
  answer         text NOT NULL DEFAULT '',
  decided_by     uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_shift_requests_one ON hr_shift_requests (clinic_user_id, day) WHERE status IN ('colleague', 'waiting');
CREATE INDEX IF NOT EXISTS hr_shift_requests_open ON hr_shift_requests (clinic_id) WHERE status IN ('colleague', 'waiting');

-- ---------------------------------------------------------------- payroll
-- A person's pay from a date on; the earlier rows are its history.
CREATE TABLE IF NOT EXISTS hr_salaries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  effective_from date NOT NULL,
  basic          numeric(12,2) NOT NULL CHECK (basic >= 0),
  -- [{ name, kind: 'allowance' | 'deduction', unit: 'amount' | 'percent', value }]; a percent is of the basic pay.
  parts          jsonb NOT NULL DEFAULT '[]',
  -- Overtime is paid at this many times the hourly pay; 0: not paid.
  overtime_times numeric(4,2) NOT NULL DEFAULT 0 CHECK (overtime_times BETWEEN 0 AND 5),
  created_by     uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_user_id, effective_from)
);

CREATE TABLE IF NOT EXISTS hr_pay_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  month       date NOT NULL CHECK (extract(day FROM month) = 1),
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'paid')),
  prepared_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  paid_on     date,
  expense_id  uuid REFERENCES expenses(id) ON DELETE SET NULL,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, month)
);

CREATE TABLE IF NOT EXISTS hr_payslips (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES hr_pay_runs(id) ON DELETE CASCADE,
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  -- Everything the payslip shows, as it was worked out: lines, days, hours, and the person's job at the time.
  figures        jsonb NOT NULL,
  -- One-off lines added by hand: [{ name, amount }], a minus takes off.
  extras         jsonb NOT NULL DEFAULT '[]',
  -- Overtime minutes set by hand instead of those from attendance.
  overtime_set   integer CHECK (overtime_set >= 0),
  gross          numeric(12,2) NOT NULL,
  deductions     numeric(12,2) NOT NULL,
  net            numeric(12,2) NOT NULL,
  UNIQUE (run_id, clinic_user_id)
);
CREATE INDEX IF NOT EXISTS hr_payslips_person ON hr_payslips (clinic_user_id);

-- ---------------------------------------------------------------- performance
CREATE TABLE IF NOT EXISTS hr_goals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  title          text NOT NULL,
  details        text NOT NULL DEFAULT '',
  due_on         date,
  progress       integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
  created_by     uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_goals_person ON hr_goals (clinic_user_id);

CREATE TABLE IF NOT EXISTS hr_reviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  reviewer_id    uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  period         text NOT NULL,
  due_on         date,
  -- own: the person writes about themselves first; review: the reviewer's turn; shared: the person sees it; closed: they have read it.
  status         text NOT NULL DEFAULT 'own' CHECK (status IN ('own', 'review', 'shared', 'closed')),
  own_words      text NOT NULL DEFAULT '',
  ratings        jsonb NOT NULL DEFAULT '{}',
  strengths      text NOT NULL DEFAULT '',
  improve        text NOT NULL DEFAULT '',
  answer         text NOT NULL DEFAULT '',
  shared_at      timestamptz,
  created_by     uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_reviews_person ON hr_reviews (clinic_user_id);
CREATE INDEX IF NOT EXISTS hr_reviews_reviewer ON hr_reviews (reviewer_id);

CREATE TABLE IF NOT EXISTS hr_feedback (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  from_id        uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  body           text NOT NULL,
  hr_only        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_feedback_person ON hr_feedback (clinic_user_id);

-- ---------------------------------------------------------------- recruitment
CREATE TABLE IF NOT EXISTS hr_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  title           text NOT NULL,
  department_id   uuid REFERENCES clinic_departments(id) ON DELETE SET NULL,
  role_key        text NOT NULL DEFAULT '',
  employment_type text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'intern', 'visiting')),
  openings        integer NOT NULL DEFAULT 1 CHECK (openings BETWEEN 1 AND 100),
  description     text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_by      uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_jobs_clinic ON hr_jobs (clinic_id, status);

CREATE TABLE IF NOT EXISTS hr_candidates (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  job_id         uuid NOT NULL REFERENCES hr_jobs(id) ON DELETE CASCADE,
  name           text NOT NULL,
  email          text NOT NULL DEFAULT '',
  mobile         text NOT NULL DEFAULT '',
  source         text NOT NULL DEFAULT '',
  notes          text NOT NULL DEFAULT '',
  stage          text NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied', 'interview', 'offer', 'hired', 'rejected')),
  file           jsonb,                 -- the CV
  -- Hired: their staff account.
  clinic_user_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_candidates_job ON hr_candidates (job_id, stage);

CREATE TABLE IF NOT EXISTS hr_interviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  candidate_id   uuid NOT NULL REFERENCES hr_candidates(id) ON DELETE CASCADE,
  starts_at      timestamptz NOT NULL,
  interviewer_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  place          text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'cancelled')),
  rating         integer CHECK (rating BETWEEN 1 AND 5),
  notes          text NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_interviews_candidate ON hr_interviews (candidate_id);
CREATE INDEX IF NOT EXISTS hr_interviews_interviewer ON hr_interviews (interviewer_id, starts_at) WHERE status = 'planned';

-- ---------------------------------------------------------------- announcements
CREATE TABLE IF NOT EXISTS hr_notices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'notice' CHECK (kind IN ('notice', 'policy', 'holiday', 'news')),
  title       text NOT NULL,
  body        text NOT NULL,
  -- Who it is for: a role and/or a department; both empty: everyone.
  role_key    text NOT NULL DEFAULT '',
  department_id uuid REFERENCES clinic_departments(id) ON DELETE CASCADE,
  -- Each reader confirms they have read it (policies).
  confirm     boolean NOT NULL DEFAULT false,
  file        jsonb,
  created_by  uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  removed_at  timestamptz
);
CREATE INDEX IF NOT EXISTS hr_notices_clinic ON hr_notices (clinic_id, created_at DESC) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS hr_notice_reads (
  notice_id      uuid NOT NULL REFERENCES hr_notices(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  read_at        timestamptz NOT NULL DEFAULT now(),
  confirmed_at   timestamptz,
  PRIMARY KEY (notice_id, clinic_user_id)
);

-- Leave requests left undecided when they were taken out of the app stay out of it: whoever still wants the days asks again.
UPDATE clinic_staff_leave SET status = 'cancelled' WHERE status = 'pending';
