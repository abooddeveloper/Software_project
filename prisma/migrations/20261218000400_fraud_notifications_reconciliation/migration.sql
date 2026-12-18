-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('SMS', 'PUSH');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'UNDELIVERED');

-- CreateEnum
CREATE TYPE "ReconciliationDifferenceType" AS ENUM ('UNKNOWN_CONFIRMED', 'UNKNOWN_FAILED', 'MISSING_AT_BILLER', 'MISSING_AT_PAYLINK', 'AMOUNT_MISMATCH', 'STATUS_MISMATCH');

-- CreateEnum
CREATE TYPE "ReconciliationResolution" AS ENUM ('AUTO_RESOLVED', 'NEEDS_REVIEW', 'ACTION_FAILED');

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "recipient_user_id" UUID,
    "recipient_address" VARCHAR(40),
    "channel" "NotificationChannel" NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "template_code" VARCHAR(60) NOT NULL,
    "source_event_id" VARCHAR(100) NOT NULL,
    "payment_reference" VARCHAR(80),
    "business_reference" VARCHAR(160),
    "message" VARCHAR(1000) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_reports" (
    "id" UUID NOT NULL,
    "biller_code" VARCHAR(40) NOT NULL,
    "business_day" DATE NOT NULL,
    "run_by_user_id" UUID NOT NULL,
    "settlement_row_count" INTEGER NOT NULL,
    "paylink_payment_count" INTEGER NOT NULL,
    "matched_count" INTEGER NOT NULL,
    "missing_at_biller_count" INTEGER NOT NULL,
    "missing_at_paylink_count" INTEGER NOT NULL,
    "amount_mismatch_count" INTEGER NOT NULL,
    "status_mismatch_count" INTEGER NOT NULL,
    "unknown_confirmed_count" INTEGER NOT NULL,
    "unknown_failed_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reconciliation_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_differences" (
    "id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "payment_reference" VARCHAR(80) NOT NULL,
    "type" "ReconciliationDifferenceType" NOT NULL,
    "resolution" "ReconciliationResolution" NOT NULL,
    "paylink_status" VARCHAR(20),
    "paylink_amount" DECIMAL(14,2),
    "biller_status" VARCHAR(20),
    "biller_amount" DECIMAL(14,2),
    "note" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reconciliation_differences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_code_channel_key" ON "notification_templates"("code", "channel");

-- CreateIndex
CREATE INDEX "notifications_recipient_created_at_idx" ON "notifications"("recipient_user_id", "created_at");

-- CreateIndex
CREATE INDEX "notifications_payment_reference_idx" ON "notifications"("payment_reference");

-- CreateIndex
CREATE INDEX "notifications_status_idx" ON "notifications"("status");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_source_event_channel_key" ON "notifications"("source_event_id", "channel");

-- CreateIndex
CREATE INDEX "reconciliation_reports_biller_day_idx" ON "reconciliation_reports"("biller_code", "business_day");

-- CreateIndex
CREATE INDEX "reconciliation_reports_created_at_idx" ON "reconciliation_reports"("created_at");

-- CreateIndex
CREATE INDEX "reconciliation_differences_report_idx" ON "reconciliation_differences"("report_id");

-- CreateIndex
CREATE INDEX "reconciliation_differences_payment_reference_idx" ON "reconciliation_differences"("payment_reference");

-- AddForeignKey
ALTER TABLE "reconciliation_differences" ADD CONSTRAINT "reconciliation_differences_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reconciliation_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Guard rails
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_attempts_non_negative" CHECK ("attempts" >= 0);

-- Seed notification templates (US-26 AC4). Placeholders: {{biller}}, {{amount}}, {{fee}}, {{total}}, {{reference}}, {{reason}}.
INSERT INTO "notification_templates" ("id", "code", "channel", "body", "updated_at") VALUES
    (gen_random_uuid(), 'PAYMENT_COMPLETED', 'SMS', 'PayLink: your {{biller}} payment of {{amount}} EGP is complete. Fee {{fee}} EGP, total {{total}} EGP. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_COMPLETED', 'PUSH', 'Payment complete: {{biller}} {{amount}} EGP + fee {{fee}} EGP = {{total}} EGP. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_FAILED', 'SMS', 'PayLink: your {{biller}} payment of {{amount}} EGP (fee {{fee}} EGP, total {{total}} EGP) failed: {{reason}}. Your money was returned to your wallet. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_FAILED', 'PUSH', 'Payment failed: {{biller}} {{amount}} EGP. Reason: {{reason}}. {{total}} EGP was returned to your wallet. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_REFUNDED', 'SMS', 'PayLink: your {{biller}} payment of {{amount}} EGP (fee {{fee}} EGP) was refunded: {{reason}}. {{total}} EGP was credited to your wallet. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_REFUNDED', 'PUSH', 'Payment refunded: {{biller}} {{total}} EGP credited to your wallet. Reason: {{reason}}. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_UNKNOWN', 'SMS', 'PayLink: your {{biller}} payment of {{amount}} EGP (fee {{fee}} EGP, total {{total}} EGP) is being processed. Your money is held safely, not lost. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_UNKNOWN', 'PUSH', 'Payment processing: {{biller}} {{total}} EGP is held safely while we confirm with the biller. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_REJECTED', 'SMS', 'PayLink: your {{biller}} payment of {{amount}} EGP was rejected: {{reason}}. No money was taken. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'PAYMENT_REJECTED', 'PUSH', 'Payment rejected: {{biller}} {{amount}} EGP. Reason: {{reason}}. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'WALLET_TOPPED_UP', 'SMS', 'PayLink: {{amount}} EGP was added to your wallet. Ref {{reference}}.', now()),
    (gen_random_uuid(), 'WALLET_TOPPED_UP', 'PUSH', 'Wallet topped up: {{amount}} EGP added. Ref {{reference}}.', now());
