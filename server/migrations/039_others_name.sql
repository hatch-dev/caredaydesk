-- "Something else" is called "Others" (the patient writes the service they want).
UPDATE clinic_services SET name = 'Others', updated_at = now() WHERE kind = 'other' AND name = 'Something else';
