-- What a refund or credit is for, asked when the invoice has a lab test on it: one line, everything, or the other
-- treatments. Only the first two lower what the lab is due (services/labFinance.js). NULL: not asked, or from before this.
ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS about text CHECK (about IN ('item', 'all', 'other'));
ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS invoice_item_id uuid REFERENCES invoice_items(id) ON DELETE SET NULL;
