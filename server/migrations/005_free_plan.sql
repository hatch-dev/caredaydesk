-- A free plan, listed first: one practitioner, one staff login, no SMS or WhatsApp messages.
INSERT INTO plans (code, name, price_label, audience, min_practitioners, max_practitioners, staff_logins_included,
                   specialty_module_limit, sms_per_month, whatsapp_per_month, storage_gb, features, sort)
VALUES ('free', 'Free', 'Free', '1 practitioner', 1, 1, 1, 1, 0, 0, 10,
        ARRAY['Booking and calendar', 'Billing and payments', '1 staff login', 'No SMS or WhatsApp messages'], 0)
ON CONFLICT (code) DO NOTHING;
