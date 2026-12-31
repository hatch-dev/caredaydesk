-- A payment to the lab is also an expense (Lab and outside services), so it is approved and counted like the others.
-- Those recorded before this, or while the expenses module was off, have none.
ALTER TABLE lab_payouts ADD COLUMN IF NOT EXISTS expense_id uuid REFERENCES expenses(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lab_payouts_expense ON lab_payouts (expense_id) WHERE expense_id IS NOT NULL;
