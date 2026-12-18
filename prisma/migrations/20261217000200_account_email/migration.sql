-- Email is introduced additively for the email-based API while existing
-- phone-based accounts remain valid. NULL values preserve legacy records.
ALTER TABLE "users" ALTER COLUMN "phone" DROP NOT NULL;
ALTER TABLE "users" ADD COLUMN "email" VARCHAR(320);
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
