-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('INITIATED', 'FUNDS_HELD', 'SENT_TO_BILLER', 'COMPLETED', 'FAILED', 'UNKNOWN', 'REJECTED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentChannel" AS ENUM ('APP', 'AGENT');

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "reference" VARCHAR(40) NOT NULL,
    "payer_user_id" UUID NOT NULL,
    "channel" "PaymentChannel" NOT NULL DEFAULT 'APP',
    "customer_phone" VARCHAR(20),
    "biller_id" UUID NOT NULL,
    "biller_code" VARCHAR(40) NOT NULL,
    "biller_name" VARCHAR(120) NOT NULL,
    "service_id" UUID NOT NULL,
    "service_code" VARCHAR(60) NOT NULL,
    "fields" JSONB NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "fee" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "commission" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "promotion_applied" BOOLEAN NOT NULL DEFAULT false,
    "status" "PaymentStatus" NOT NULL DEFAULT 'INITIATED',
    "idempotency_key" VARCHAR(160) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "biller_reference" VARCHAR(160),
    "failure_code" VARCHAR(80),
    "failure_message" VARCHAR(500),
    "unknown_since" TIMESTAMPTZ(6),
    "requery_count" INTEGER NOT NULL DEFAULT 0,
    "next_requery_at" TIMESTAMPTZ(6),
    "callback_deadline" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_status_history" (
    "id" BIGSERIAL NOT NULL,
    "payment_id" UUID NOT NULL,
    "from_status" "PaymentStatus",
    "to_status" "PaymentStatus" NOT NULL,
    "event" VARCHAR(60) NOT NULL,
    "actor" VARCHAR(80) NOT NULL,
    "note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payments_reference_key" ON "payments"("reference");

-- CreateIndex
CREATE INDEX "payments_payer_created_at_idx" ON "payments"("payer_user_id", "created_at");

-- CreateIndex
CREATE INDEX "payments_status_requery_idx" ON "payments"("status", "next_requery_at");

-- CreateIndex
CREATE INDEX "payments_biller_created_at_idx" ON "payments"("biller_code", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payments_payer_idempotency_key" ON "payments"("payer_user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "payment_status_history_payment_idx" ON "payment_status_history"("payment_id", "created_at");

-- AddForeignKey
ALTER TABLE "payment_status_history" ADD CONSTRAINT "payment_status_history_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "payments"
    ADD CONSTRAINT "payments_amounts_check" CHECK ("amount" > 0 AND "fee" >= 0 AND "commission" >= 0 AND "total" = "amount" + "fee" AND "commission" <= "fee");

-- Status history is append-only.
CREATE TRIGGER "payment_status_history_immutable"
    BEFORE UPDATE OR DELETE ON "payment_status_history"
    FOR EACH ROW EXECUTE FUNCTION "paylink_reject_ledger_mutation"();
