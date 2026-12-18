-- Corrective migration for registration identifiers and name validation.
ALTER TABLE "users"
  ADD CONSTRAINT "users_phone_eg_format_check"
  CHECK ("phone" IS NULL OR "phone" ~ '^01[0125][0-9]{8}$');

ALTER TABLE "users"
  ADD CONSTRAINT "users_name_not_blank_check"
  CHECK (btrim("name") <> '');

ALTER TABLE "users"
  ADD CONSTRAINT "users_has_login_identifier_check"
  CHECK ("phone" IS NOT NULL OR "email" IS NOT NULL);
