-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CUSTOMER', 'AGENT', 'ADMIN', 'SUPPORT');

-- CreateEnum
CREATE TYPE "VerificationLevel" AS ENUM ('BASIC', 'VERIFIED');

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'BLOCKED');

-- CreateEnum
CREATE TYPE "CurrencyCode" AS ENUM ('EGP');

-- CreateEnum
CREATE TYPE "LedgerAccountCategory" AS ENUM ('CUSTOMER_AVAILABLE', 'CUSTOMER_HELD', 'AGENT_AVAILABLE', 'AGENT_HELD', 'SYSTEM_FUNDING', 'SYSTEM_CLEARING', 'BILLER_PAYABLE', 'FEE_REVENUE', 'AGENT_COMMISSION_PAYABLE');

-- CreateEnum
CREATE TYPE "LedgerSide" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "LedgerTransactionStatus" AS ENUM ('POSTING', 'POSTED');

-- CreateEnum
CREATE TYPE "LedgerTransactionType" AS ENUM ('CARD_TOP_UP', 'AGENT_CASH_TOP_UP', 'PAYMENT_HOLD', 'PAYMENT_CAPTURE', 'PAYMENT_HOLD_RELEASE', 'PAYMENT_REFUND', 'AGENT_COMMISSION', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "WalletTopUpMethod" AS ENUM ('SIMULATED_CARD', 'AGENT_CASH');

-- CreateEnum
CREATE TYPE "WalletTopUpStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');

-- CreateEnum
CREATE TYPE "WalletHoldStatus" AS ENUM ('OPEN', 'CAPTURED', 'RELEASED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'CUSTOMER',
    "verification_level" "VerificationLevel" NOT NULL DEFAULT 'BASIC',
    "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "blocked_until" TIMESTAMPTZ(6),
    "block_reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_accounts" (
    "id" UUID NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "category" "LedgerAccountCategory" NOT NULL,
    "currency" "CurrencyCode" NOT NULL DEFAULT 'EGP',
    "wallet_id" UUID,
    "external_reference" VARCHAR(160),
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "posting_version" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_transactions" (
    "id" UUID NOT NULL,
    "business_reference" VARCHAR(160) NOT NULL,
    "idempotency_key" VARCHAR(160) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "type" "LedgerTransactionType" NOT NULL,
    "status" "LedgerTransactionStatus" NOT NULL DEFAULT 'POSTING',
    "description" VARCHAR(500) NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" BIGSERIAL NOT NULL,
    "transaction_id" UUID NOT NULL,
    "ledger_account_id" UUID NOT NULL,
    "side" "LedgerSide" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_top_ups" (
    "id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "source_agent_wallet_id" UUID,
    "actor_user_id" UUID NOT NULL,
    "method" "WalletTopUpMethod" NOT NULL,
    "status" "WalletTopUpStatus" NOT NULL DEFAULT 'PENDING',
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" "CurrencyCode" NOT NULL DEFAULT 'EGP',
    "business_reference" VARCHAR(160) NOT NULL,
    "idempotency_key" VARCHAR(160) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "provider_reference" VARCHAR(160),
    "decline_code" VARCHAR(80),
    "ledger_transaction_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "wallet_top_ups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_holds" (
    "id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "initiated_by_user_id" UUID NOT NULL,
    "payment_reference" VARCHAR(160) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" "CurrencyCode" NOT NULL DEFAULT 'EGP',
    "status" "WalletHoldStatus" NOT NULL DEFAULT 'OPEN',
    "idempotency_key" VARCHAR(160) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "hold_ledger_transaction_id" UUID NOT NULL,
    "capture_ledger_transaction_id" UUID,
    "release_ledger_transaction_id" UUID,
    "captured_by_user_id" UUID,
    "released_by_user_id" UUID,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "captured_at" TIMESTAMPTZ(6),
    "released_at" TIMESTAMPTZ(6),

    CONSTRAINT "wallet_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_refunds" (
    "id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "payment_reference" VARCHAR(160) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" "CurrencyCode" NOT NULL DEFAULT 'EGP',
    "idempotency_key" VARCHAR(160) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "support_approver_user_id" UUID NOT NULL,
    "approval_reference" VARCHAR(160) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "ledger_transaction_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "actor_user_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "entity_type" VARCHAR(100) NOT NULL,
    "entity_id" UUID,
    "reason" VARCHAR(500),
    "before" JSONB,
    "after" JSONB,
    "request_id" VARCHAR(160),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE INDEX "users_role_status_idx" ON "users"("role", "status");

-- CreateIndex
CREATE INDEX "users_created_at_idx" ON "users"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_user_id_key" ON "wallets"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_code_key" ON "ledger_accounts"("code");

-- CreateIndex
CREATE INDEX "ledger_accounts_category_currency_idx" ON "ledger_accounts"("category", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_wallet_category_currency_key" ON "ledger_accounts"("wallet_id", "category", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_category_external_currency_key" ON "ledger_accounts"("category", "external_reference", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_transactions_business_reference_key" ON "ledger_transactions"("business_reference");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_transactions_idempotency_key_key" ON "ledger_transactions"("idempotency_key");

-- CreateIndex
CREATE INDEX "ledger_transactions_type_posted_at_idx" ON "ledger_transactions"("type", "posted_at");

-- CreateIndex
CREATE INDEX "ledger_entries_transaction_id_idx" ON "ledger_entries"("transaction_id");

-- CreateIndex
CREATE INDEX "ledger_entries_account_created_at_idx" ON "ledger_entries"("ledger_account_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_top_ups_business_reference_key" ON "wallet_top_ups"("business_reference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_top_ups_idempotency_key_key" ON "wallet_top_ups"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_top_ups_ledger_transaction_id_key" ON "wallet_top_ups"("ledger_transaction_id");

-- CreateIndex
CREATE INDEX "wallet_top_ups_wallet_created_at_idx" ON "wallet_top_ups"("wallet_id", "created_at");

-- CreateIndex
CREATE INDEX "wallet_top_ups_status_created_at_idx" ON "wallet_top_ups"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_holds_payment_reference_key" ON "wallet_holds"("payment_reference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_holds_idempotency_key_key" ON "wallet_holds"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_holds_hold_ledger_transaction_id_key" ON "wallet_holds"("hold_ledger_transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_holds_capture_ledger_transaction_id_key" ON "wallet_holds"("capture_ledger_transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_holds_release_ledger_transaction_id_key" ON "wallet_holds"("release_ledger_transaction_id");

-- CreateIndex
CREATE INDEX "wallet_holds_wallet_status_opened_at_idx" ON "wallet_holds"("wallet_id", "status", "opened_at");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_refunds_payment_reference_key" ON "wallet_refunds"("payment_reference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_refunds_idempotency_key_key" ON "wallet_refunds"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_refunds_approval_reference_key" ON "wallet_refunds"("approval_reference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_refunds_ledger_transaction_id_key" ON "wallet_refunds"("ledger_transaction_id");

-- CreateIndex
CREATE INDEX "wallet_refunds_wallet_created_at_idx" ON "wallet_refunds"("wallet_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_actor_created_at_idx" ON "audit_logs"("actor_user_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_created_at_idx" ON "audit_logs"("entity_type", "entity_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_ledger_account_id_fkey" FOREIGN KEY ("ledger_account_id") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_top_ups" ADD CONSTRAINT "wallet_top_ups_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_top_ups" ADD CONSTRAINT "wallet_top_ups_source_agent_wallet_id_fkey" FOREIGN KEY ("source_agent_wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_top_ups" ADD CONSTRAINT "wallet_top_ups_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_top_ups" ADD CONSTRAINT "wallet_top_ups_ledger_transaction_id_fkey" FOREIGN KEY ("ledger_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_initiated_by_user_id_fkey" FOREIGN KEY ("initiated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_captured_by_user_id_fkey" FOREIGN KEY ("captured_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_released_by_user_id_fkey" FOREIGN KEY ("released_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_hold_ledger_transaction_id_fkey" FOREIGN KEY ("hold_ledger_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_capture_ledger_transaction_id_fkey" FOREIGN KEY ("capture_ledger_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_release_ledger_transaction_id_fkey" FOREIGN KEY ("release_ledger_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_refunds" ADD CONSTRAINT "wallet_refunds_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_refunds" ADD CONSTRAINT "wallet_refunds_payment_reference_fkey" FOREIGN KEY ("payment_reference") REFERENCES "wallet_holds"("payment_reference") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_refunds" ADD CONSTRAINT "wallet_refunds_support_approver_user_id_fkey" FOREIGN KEY ("support_approver_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_refunds" ADD CONSTRAINT "wallet_refunds_ledger_transaction_id_fkey" FOREIGN KEY ("ledger_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Domain invariants that Prisma's schema language cannot express directly.
ALTER TABLE "ledger_accounts"
    ADD CONSTRAINT "ledger_accounts_owner_shape_check" CHECK (
        ("wallet_id" IS NOT NULL AND "is_system" = false AND "external_reference" IS NULL
            AND "category" IN ('CUSTOMER_AVAILABLE', 'CUSTOMER_HELD', 'AGENT_AVAILABLE', 'AGENT_HELD'))
        OR
        ("wallet_id" IS NULL AND "is_system" = true AND "external_reference" IS NOT NULL
            AND "category" IN ('SYSTEM_FUNDING', 'SYSTEM_CLEARING', 'BILLER_PAYABLE', 'FEE_REVENUE', 'AGENT_COMMISSION_PAYABLE'))
    ),
    ADD CONSTRAINT "ledger_accounts_posting_version_nonnegative_check" CHECK ("posting_version" >= 0);

ALTER TABLE "ledger_entries"
    ADD CONSTRAINT "ledger_entries_amount_positive_check" CHECK ("amount" > 0);
ALTER TABLE "wallet_top_ups"
    ADD CONSTRAINT "wallet_top_ups_amount_positive_check" CHECK ("amount" > 0),
    ADD CONSTRAINT "wallet_top_ups_status_posting_check" CHECK (
        ("status" = 'APPROVED' AND "ledger_transaction_id" IS NOT NULL AND "completed_at" IS NOT NULL)
        OR ("status" IN ('PENDING', 'DECLINED') AND "ledger_transaction_id" IS NULL)
    ),
    ADD CONSTRAINT "wallet_top_ups_method_source_check" CHECK (
        ("method" = 'SIMULATED_CARD' AND "source_agent_wallet_id" IS NULL)
        OR ("method" = 'AGENT_CASH' AND "source_agent_wallet_id" IS NOT NULL AND "source_agent_wallet_id" <> "wallet_id")
    ),
    ADD CONSTRAINT "wallet_top_ups_decline_code_check" CHECK (
        ("status" = 'DECLINED' AND "decline_code" IS NOT NULL)
        OR ("status" <> 'DECLINED' AND "decline_code" IS NULL)
    );
ALTER TABLE "wallet_holds"
    ADD CONSTRAINT "wallet_holds_amount_positive_check" CHECK ("amount" > 0),
    ADD CONSTRAINT "wallet_holds_state_posting_check" CHECK (
        ("status" = 'OPEN' AND "capture_ledger_transaction_id" IS NULL AND "release_ledger_transaction_id" IS NULL
            AND "captured_at" IS NULL AND "released_at" IS NULL)
        OR ("status" = 'CAPTURED' AND "capture_ledger_transaction_id" IS NOT NULL AND "release_ledger_transaction_id" IS NULL
            AND "captured_at" IS NOT NULL AND "released_at" IS NULL)
        OR ("status" = 'RELEASED' AND "release_ledger_transaction_id" IS NOT NULL AND "capture_ledger_transaction_id" IS NULL
            AND "released_at" IS NOT NULL AND "captured_at" IS NULL)
    );
ALTER TABLE "wallet_refunds"
    ADD CONSTRAINT "wallet_refunds_amount_positive_check" CHECK ("amount" > 0);

-- The ledger is append-only. Corrections are represented by new compensating
-- transactions; posted entries and their transaction envelopes cannot change.
CREATE FUNCTION "paylink_reject_ledger_mutation"() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'posted ledger rows are immutable; post a compensating transaction'
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "paylink_ledger_transaction_state_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'posted ledger transactions cannot be deleted'
            USING ERRCODE = '55000';
    END IF;
    IF OLD."status" <> 'POSTING'
       OR NEW."status" <> 'POSTED'
       OR (NEW."id", NEW."business_reference", NEW."idempotency_key", NEW."request_hash", NEW."type", NEW."description", NEW."metadata", NEW."created_at", NEW."posted_at")
          IS DISTINCT FROM
          (OLD."id", OLD."business_reference", OLD."idempotency_key", OLD."request_hash", OLD."type", OLD."description", OLD."metadata", OLD."created_at", OLD."posted_at") THEN
        RAISE EXCEPTION 'ledger transaction may only transition once from POSTING to POSTED'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "paylink_ledger_transaction_initial_state_guard"() RETURNS trigger AS $$
BEGIN
    IF NEW."status" <> 'POSTING' THEN
        RAISE EXCEPTION 'ledger transactions must be created in POSTING state'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ledger_transactions_initial_state_only"
    BEFORE INSERT ON "ledger_transactions"
    FOR EACH ROW EXECUTE FUNCTION "paylink_ledger_transaction_initial_state_guard"();
CREATE TRIGGER "ledger_transactions_immutable"
    BEFORE UPDATE OR DELETE ON "ledger_transactions"
    FOR EACH ROW EXECUTE FUNCTION "paylink_ledger_transaction_state_guard"();
CREATE TRIGGER "ledger_entries_immutable"
    BEFORE UPDATE OR DELETE ON "ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION "paylink_reject_ledger_mutation"();

CREATE FUNCTION "paylink_ledger_entry_posting_window"() RETURNS trigger AS $$
DECLARE tx_status "LedgerTransactionStatus";
BEGIN
    SELECT "status" INTO tx_status FROM "ledger_transactions" WHERE "id" = NEW."transaction_id" FOR UPDATE;
    IF tx_status <> 'POSTING' THEN
        RAISE EXCEPTION 'ledger entries can only be added while their transaction is POSTING'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "ledger_entries_only_during_posting"
    BEFORE INSERT ON "ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION "paylink_ledger_entry_posting_window"();

CREATE TRIGGER "audit_logs_immutable"
    BEFORE UPDATE OR DELETE ON "audit_logs"
    FOR EACH ROW EXECUTE FUNCTION "paylink_reject_ledger_mutation"();

-- Deferred so a posting transaction can insert its envelope and all entries
-- within one SQL transaction. The check runs at commit, not per journal line.
CREATE FUNCTION "paylink_assert_ledger_transaction_balanced"() RETURNS trigger AS $$
DECLARE
    target_transaction_id UUID;
    entry_count BIGINT;
    currency_count BIGINT;
    debit_total NUMERIC(14,2);
    credit_total NUMERIC(14,2);
    transaction_status "LedgerTransactionStatus";
    affected_account RECORD;
    wallet_balance NUMERIC(14,2);
BEGIN
    IF TG_TABLE_NAME = 'ledger_transactions' THEN
        target_transaction_id := NEW."id";
    ELSIF TG_OP = 'DELETE' THEN
        target_transaction_id := OLD."transaction_id";
    ELSE
        target_transaction_id := NEW."transaction_id";
    END IF;

    SELECT "status" INTO transaction_status
      FROM "ledger_transactions" WHERE "id" = target_transaction_id;
    IF transaction_status IS DISTINCT FROM 'POSTED' THEN
        RAISE EXCEPTION 'ledger transaction % must be posted before commit', target_transaction_id
            USING ERRCODE = '23514';
    END IF;

    SELECT COUNT(*), COUNT(DISTINCT account."currency"),
           COALESCE(SUM(entry."amount") FILTER (WHERE entry."side" = 'DEBIT'), 0),
           COALESCE(SUM(entry."amount") FILTER (WHERE entry."side" = 'CREDIT'), 0)
      INTO entry_count, currency_count, debit_total, credit_total
      FROM "ledger_entries" entry
      JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
     WHERE entry."transaction_id" = target_transaction_id;

    IF entry_count < 2 OR currency_count <> 1 OR debit_total <= 0 OR debit_total <> credit_total THEN
        RAISE EXCEPTION 'ledger transaction % is not a balanced double-entry posting', target_transaction_id
            USING ERRCODE = '23514';
    END IF;

    -- Bump a non-financial row version to serialize concurrent postings that
    -- affect the same wallet account, then enforce its derived liability floor.
    FOR affected_account IN
        SELECT DISTINCT account."id"
          FROM "ledger_entries" entry
          JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
         WHERE entry."transaction_id" = target_transaction_id
           AND account."wallet_id" IS NOT NULL
         ORDER BY account."id"
    LOOP
        UPDATE "ledger_accounts"
           SET "posting_version" = "posting_version" + 1
         WHERE "id" = affected_account."id";
        SELECT COALESCE(SUM(CASE WHEN entry."side" = 'CREDIT' THEN entry."amount" ELSE -entry."amount" END), 0)
          INTO wallet_balance
          FROM "ledger_entries" entry
         WHERE entry."ledger_account_id" = affected_account."id";
        IF wallet_balance < 0 THEN
            RAISE EXCEPTION 'posting would make wallet ledger account % negative', affected_account."id"
                USING ERRCODE = '23514';
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "ledger_transactions_balanced_at_commit"
    AFTER INSERT ON "ledger_transactions"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "paylink_assert_ledger_transaction_balanced"();

-- Wallets are provisioned only for customer and agent principals.
CREATE FUNCTION "paylink_validate_wallet_owner"() RETURNS trigger AS $$
DECLARE owner_role "UserRole";
BEGIN
    SELECT "role" INTO owner_role FROM "users" WHERE "id" = NEW."user_id";
    IF owner_role NOT IN ('CUSTOMER', 'AGENT') THEN
        RAISE EXCEPTION 'wallet owners must have CUSTOMER or AGENT role' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "wallet_owner_role_check"
    BEFORE INSERT OR UPDATE OF "user_id" ON "wallets"
    FOR EACH ROW EXECUTE FUNCTION "paylink_validate_wallet_owner"();

CREATE FUNCTION "paylink_wallet_owner_role_immutable"() RETURNS trigger AS $$
BEGIN
    IF NEW."role" IS DISTINCT FROM OLD."role"
       AND EXISTS (SELECT 1 FROM "wallets" WHERE "user_id" = OLD."id") THEN
        RAISE EXCEPTION 'a user role cannot change while the user owns a wallet'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "wallet_owner_role_immutable"
    BEFORE UPDATE OF "role" ON "users"
    FOR EACH ROW EXECUTE FUNCTION "paylink_wallet_owner_role_immutable"();

CREATE FUNCTION "paylink_validate_ledger_account_owner"() RETURNS trigger AS $$
DECLARE owner_role "UserRole";
BEGIN
    IF NEW."wallet_id" IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT owner."role" INTO owner_role
      FROM "wallets" wallet JOIN "users" owner ON owner."id" = wallet."user_id"
     WHERE wallet."id" = NEW."wallet_id";
    IF (owner_role = 'CUSTOMER' AND NEW."category" NOT IN ('CUSTOMER_AVAILABLE', 'CUSTOMER_HELD'))
       OR (owner_role = 'AGENT' AND NEW."category" NOT IN ('AGENT_AVAILABLE', 'AGENT_HELD')) THEN
        RAISE EXCEPTION 'ledger account category does not match wallet owner role' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "ledger_account_owner_role_check"
    BEFORE INSERT OR UPDATE OF "wallet_id", "category" ON "ledger_accounts"
    FOR EACH ROW EXECUTE FUNCTION "paylink_validate_ledger_account_owner"();

CREATE FUNCTION "paylink_protect_used_ledger_account"() RETURNS trigger AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ledger_entries" WHERE "ledger_account_id" = OLD."id")
       AND (NEW."code", NEW."category", NEW."currency", NEW."wallet_id", NEW."external_reference", NEW."is_system")
           IS DISTINCT FROM
           (OLD."code", OLD."category", OLD."currency", OLD."wallet_id", OLD."external_reference", OLD."is_system") THEN
        RAISE EXCEPTION 'a ledger account with entries cannot change identity or classification'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "ledger_account_used_identity_immutable"
    BEFORE UPDATE ON "ledger_accounts"
    FOR EACH ROW EXECUTE FUNCTION "paylink_protect_used_ledger_account"();

-- An operation record can only point to a journal transaction of its matching
-- type and reference. These checks are deferred to support atomic multi-row posts.
CREATE FUNCTION "paylink_assert_top_up_posting"() RETURNS trigger AS $$
DECLARE
    recipient_role "UserRole";
    recipient_owner UUID;
    source_role "UserRole";
    source_owner UUID;
    tx_type "LedgerTransactionType";
    tx_reference VARCHAR(160);
    tx_idempotency_key VARCHAR(160);
    tx_request_hash CHAR(64);
    wallet_credit NUMERIC(14,2);
    source_debit NUMERIC(14,2);
    clearing_debit NUMERIC(14,2);
    line_count BIGINT;
BEGIN
    IF NEW."status" <> 'APPROVED' THEN
        RETURN NULL;
    END IF;

    SELECT tx."type", tx."business_reference", tx."idempotency_key", tx."request_hash"
      INTO tx_type, tx_reference, tx_idempotency_key, tx_request_hash FROM "ledger_transactions" tx
     WHERE tx."id" = NEW."ledger_transaction_id";
    IF tx_reference IS DISTINCT FROM NEW."business_reference"
       OR tx_idempotency_key IS DISTINCT FROM NEW."idempotency_key"
       OR tx_request_hash IS DISTINCT FROM NEW."request_hash"
       OR (NEW."method" = 'SIMULATED_CARD' AND tx_type IS DISTINCT FROM 'CARD_TOP_UP'::"LedgerTransactionType")
       OR (NEW."method" = 'AGENT_CASH' AND tx_type IS DISTINCT FROM 'AGENT_CASH_TOP_UP'::"LedgerTransactionType") THEN
        RAISE EXCEPTION 'top-up ledger transaction type/reference mismatch' USING ERRCODE = '23514';
    END IF;

    SELECT owner."role", owner."id" INTO recipient_role, recipient_owner
      FROM "wallets" wallet JOIN "users" owner ON owner."id" = wallet."user_id"
     WHERE wallet."id" = NEW."wallet_id";
    SELECT COUNT(*) INTO line_count FROM "ledger_entries" WHERE "transaction_id" = NEW."ledger_transaction_id";
    SELECT COALESCE(SUM(entry."amount"), 0) INTO wallet_credit
      FROM "ledger_entries" entry JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
      JOIN "wallets" wallet ON wallet."id" = account."wallet_id"
     WHERE entry."transaction_id" = NEW."ledger_transaction_id" AND entry."side" = 'CREDIT'
       AND account."category" = 'CUSTOMER_AVAILABLE' AND wallet."id" = NEW."wallet_id";

    IF recipient_role <> 'CUSTOMER' OR wallet_credit <> NEW."amount" OR line_count <> 2 THEN
        RAISE EXCEPTION 'approved top-up must credit the customer wallet for its exact amount using two entries' USING ERRCODE = '23514';
    END IF;

    IF NEW."method" = 'SIMULATED_CARD' THEN
        IF recipient_owner <> NEW."actor_user_id" THEN
            RAISE EXCEPTION 'card top-up actor must own the recipient wallet' USING ERRCODE = '23514';
        END IF;
        SELECT COALESCE(SUM(entry."amount"), 0) INTO clearing_debit
          FROM "ledger_entries" entry JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
         WHERE entry."transaction_id" = NEW."ledger_transaction_id" AND entry."side" = 'DEBIT'
           AND account."category" = 'SYSTEM_CLEARING' AND account."external_reference" = 'SIMULATED_CARD_GATEWAY';
        IF clearing_debit <> NEW."amount" THEN
            RAISE EXCEPTION 'simulated-card top-up must debit card clearing for its exact amount' USING ERRCODE = '23514';
        END IF;
    ELSE
        SELECT owner."role", owner."id" INTO source_role, source_owner
          FROM "wallets" wallet JOIN "users" owner ON owner."id" = wallet."user_id"
         WHERE wallet."id" = NEW."source_agent_wallet_id";
        SELECT COALESCE(SUM(entry."amount"), 0) INTO source_debit
          FROM "ledger_entries" entry JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
         WHERE entry."transaction_id" = NEW."ledger_transaction_id" AND entry."side" = 'DEBIT'
           AND account."category" = 'AGENT_AVAILABLE' AND account."wallet_id" = NEW."source_agent_wallet_id";
        IF source_role <> 'AGENT' OR source_owner <> NEW."actor_user_id" OR source_debit <> NEW."amount" THEN
            RAISE EXCEPTION 'agent-cash top-up must debit the initiating agent wallet for its exact amount' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "wallet_top_up_posting_at_commit"
    AFTER INSERT OR UPDATE ON "wallet_top_ups"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "paylink_assert_top_up_posting"();

CREATE FUNCTION "paylink_top_up_state_transition"() RETURNS trigger AS $$
BEGIN
    IF OLD."status" <> 'PENDING' OR NEW."status" NOT IN ('APPROVED', 'DECLINED')
       OR NEW."wallet_id" IS DISTINCT FROM OLD."wallet_id"
       OR NEW."source_agent_wallet_id" IS DISTINCT FROM OLD."source_agent_wallet_id"
       OR NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id"
       OR NEW."method" IS DISTINCT FROM OLD."method"
       OR NEW."amount" IS DISTINCT FROM OLD."amount"
       OR NEW."currency" IS DISTINCT FROM OLD."currency"
       OR NEW."business_reference" IS DISTINCT FROM OLD."business_reference"
       OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
       OR NEW."request_hash" IS DISTINCT FROM OLD."request_hash" THEN
        RAISE EXCEPTION 'top-up request is immutable; only PENDING to APPROVED or DECLINED is allowed'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "wallet_top_up_state_transition_only"
    BEFORE UPDATE ON "wallet_top_ups"
    FOR EACH ROW EXECUTE FUNCTION "paylink_top_up_state_transition"();

CREATE TRIGGER "wallet_refunds_immutable"
    BEFORE UPDATE OR DELETE ON "wallet_refunds"
    FOR EACH ROW EXECUTE FUNCTION "paylink_reject_ledger_mutation"();

CREATE FUNCTION "paylink_assert_hold_postings"() RETURNS trigger AS $$
DECLARE
    owner_role "UserRole";
    owner_user_id UUID;
    expected_available "LedgerAccountCategory";
    expected_held "LedgerAccountCategory";
    tx_type "LedgerTransactionType";
    tx_reference VARCHAR(160);
    tx_idempotency_key VARCHAR(160);
    tx_request_hash CHAR(64);
    debit_total NUMERIC(14,2);
    credit_total NUMERIC(14,2);
    line_count BIGINT;
BEGIN
    SELECT owner."role", owner."id" INTO owner_role, owner_user_id
      FROM "wallets" wallet JOIN "users" owner ON owner."id" = wallet."user_id"
     WHERE wallet."id" = NEW."wallet_id";
    IF owner_role = 'CUSTOMER' THEN
        expected_available := 'CUSTOMER_AVAILABLE'; expected_held := 'CUSTOMER_HELD';
    ELSIF owner_role = 'AGENT' THEN
        expected_available := 'AGENT_AVAILABLE'; expected_held := 'AGENT_HELD';
    ELSE
        RAISE EXCEPTION 'hold wallet must belong to customer or agent' USING ERRCODE = '23514';
    END IF;
    IF NEW."initiated_by_user_id" <> owner_user_id THEN
        RAISE EXCEPTION 'hold initiator must own the wallet being held' USING ERRCODE = '23514';
    END IF;

    SELECT tx."type", tx."business_reference", tx."idempotency_key", tx."request_hash"
      INTO tx_type, tx_reference, tx_idempotency_key, tx_request_hash
      FROM "ledger_transactions" tx WHERE tx."id" = NEW."hold_ledger_transaction_id";
    IF tx_type <> 'PAYMENT_HOLD' OR tx_reference <> 'HOLD:' || NEW."payment_reference"
       OR tx_idempotency_key <> NEW."idempotency_key" OR tx_request_hash <> NEW."request_hash" THEN
        RAISE EXCEPTION 'hold posting type/reference mismatch' USING ERRCODE = '23514';
    END IF;
    SELECT COUNT(*),
           COALESCE(SUM(entry."amount") FILTER (WHERE entry."side" = 'DEBIT' AND account."category" = expected_available), 0),
           COALESCE(SUM(entry."amount") FILTER (WHERE entry."side" = 'CREDIT' AND account."category" = expected_held), 0)
      INTO line_count, debit_total, credit_total
      FROM "ledger_entries" entry JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
     WHERE entry."transaction_id" = NEW."hold_ledger_transaction_id" AND account."wallet_id" = NEW."wallet_id";
    IF line_count <> 2 OR debit_total <> NEW."amount" OR credit_total <> NEW."amount" THEN
        RAISE EXCEPTION 'hold posting must transfer the exact amount from available to held' USING ERRCODE = '23514';
    END IF;

    IF NEW."status" = 'CAPTURED' THEN
        SELECT tx."type", tx."business_reference" INTO tx_type, tx_reference
          FROM "ledger_transactions" tx WHERE tx."id" = NEW."capture_ledger_transaction_id";
        SELECT COALESCE(SUM(entry."amount"), 0) INTO debit_total
          FROM "ledger_entries" entry JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
         WHERE entry."transaction_id" = NEW."capture_ledger_transaction_id" AND entry."side" = 'DEBIT'
           AND account."category" = expected_held AND account."wallet_id" = NEW."wallet_id";
        IF tx_type <> 'PAYMENT_CAPTURE' OR tx_reference <> 'CAPTURE:' || NEW."payment_reference" OR debit_total <> NEW."amount" THEN
            RAISE EXCEPTION 'capture must debit the exact amount held for this payment' USING ERRCODE = '23514';
        END IF;
    ELSIF NEW."status" = 'RELEASED' THEN
        SELECT tx."type", tx."business_reference" INTO tx_type, tx_reference
          FROM "ledger_transactions" tx WHERE tx."id" = NEW."release_ledger_transaction_id";
        SELECT COUNT(*),
               COALESCE(SUM(entry."amount") FILTER (WHERE entry."side" = 'DEBIT' AND account."category" = expected_held), 0),
               COALESCE(SUM(entry."amount") FILTER (WHERE entry."side" = 'CREDIT' AND account."category" = expected_available), 0)
          INTO line_count, debit_total, credit_total
          FROM "ledger_entries" entry JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
         WHERE entry."transaction_id" = NEW."release_ledger_transaction_id" AND account."wallet_id" = NEW."wallet_id";
        IF tx_type <> 'PAYMENT_HOLD_RELEASE' OR tx_reference <> 'RELEASE:' || NEW."payment_reference"
           OR line_count <> 2 OR debit_total <> NEW."amount" OR credit_total <> NEW."amount" THEN
            RAISE EXCEPTION 'release must transfer the exact amount from held back to available' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "wallet_hold_postings_at_commit"
    AFTER INSERT OR UPDATE ON "wallet_holds"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "paylink_assert_hold_postings"();

CREATE FUNCTION "paylink_hold_state_transition"() RETURNS trigger AS $$
BEGIN
    IF OLD."status" <> 'OPEN' OR NEW."status" NOT IN ('CAPTURED', 'RELEASED')
       OR NEW."payment_reference" IS DISTINCT FROM OLD."payment_reference"
       OR NEW."wallet_id" IS DISTINCT FROM OLD."wallet_id"
       OR NEW."amount" IS DISTINCT FROM OLD."amount"
       OR NEW."currency" IS DISTINCT FROM OLD."currency"
       OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
       OR NEW."request_hash" IS DISTINCT FROM OLD."request_hash"
       OR NEW."hold_ledger_transaction_id" IS DISTINCT FROM OLD."hold_ledger_transaction_id" THEN
        RAISE EXCEPTION 'wallet hold permits only one OPEN to terminal transition' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "wallet_hold_state_transition_only"
    BEFORE UPDATE ON "wallet_holds"
    FOR EACH ROW EXECUTE FUNCTION "paylink_hold_state_transition"();

CREATE FUNCTION "paylink_assert_refund_posting"() RETURNS trigger AS $$
DECLARE
    hold_wallet_id UUID;
    hold_amount NUMERIC(14,2);
    hold_status "WalletHoldStatus";
    owner_role "UserRole";
    expected_available "LedgerAccountCategory";
    approver_role "UserRole";
    tx_type "LedgerTransactionType";
    tx_reference VARCHAR(160);
    tx_idempotency_key VARCHAR(160);
    tx_request_hash CHAR(64);
    wallet_credit NUMERIC(14,2);
BEGIN
    SELECT "wallet_id", "amount", "status" INTO hold_wallet_id, hold_amount, hold_status
      FROM "wallet_holds" WHERE "payment_reference" = NEW."payment_reference";
    SELECT "role" INTO approver_role FROM "users" WHERE "id" = NEW."support_approver_user_id";
    SELECT owner."role" INTO owner_role FROM "wallets" wallet JOIN "users" owner ON owner."id" = wallet."user_id" WHERE wallet."id" = NEW."wallet_id";
    SELECT "type", "business_reference", "idempotency_key", "request_hash"
      INTO tx_type, tx_reference, tx_idempotency_key, tx_request_hash
      FROM "ledger_transactions" WHERE "id" = NEW."ledger_transaction_id";
    IF owner_role = 'CUSTOMER' THEN
        expected_available := 'CUSTOMER_AVAILABLE';
    ELSIF owner_role = 'AGENT' THEN
        expected_available := 'AGENT_AVAILABLE';
    END IF;
    SELECT COALESCE(SUM(entry."amount"), 0) INTO wallet_credit
      FROM "ledger_entries" entry JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
     WHERE entry."transaction_id" = NEW."ledger_transaction_id" AND entry."side" = 'CREDIT'
       AND account."wallet_id" = NEW."wallet_id" AND account."category" = expected_available;
    IF hold_status <> 'CAPTURED' OR hold_wallet_id <> NEW."wallet_id" OR hold_amount <> NEW."amount"
       OR owner_role NOT IN ('CUSTOMER', 'AGENT') OR approver_role <> 'SUPPORT' OR tx_type <> 'PAYMENT_REFUND'
       OR tx_reference <> 'REFUND:' || NEW."payment_reference"
       OR tx_idempotency_key <> NEW."idempotency_key" OR tx_request_hash <> NEW."request_hash"
       OR wallet_credit <> NEW."amount" THEN
        RAISE EXCEPTION 'completed-payment refund requires a captured hold, exact amount, support approver, and matching posting' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "wallet_refund_posting_at_commit"
    AFTER INSERT ON "wallet_refunds"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "paylink_assert_refund_posting"();
