-- CreateEnum
CREATE TYPE "BillerCategory" AS ENUM ('ELECTRICITY', 'WATER', 'MOBILE', 'INTERNET');

-- CreateEnum
CREATE TYPE "BillerIntegrationType" AS ENUM ('REST_JSON', 'SOAP_XML', 'ASYNC_CALLBACK', 'BATCH_FILE');

-- CreateTable
CREATE TABLE "billers" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "category" "BillerCategory" NOT NULL,
    "integration_type" "BillerIntegrationType" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "billers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "biller_services" (
    "id" UUID NOT NULL,
    "biller_id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "inquiry_required" BOOLEAN NOT NULL DEFAULT true,
    "min_amount" DECIMAL(14,2) NOT NULL,
    "max_amount" DECIMAL(14,2) NOT NULL,
    "input_fields" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "biller_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_rules" (
    "id" UUID NOT NULL,
    "category" "BillerCategory" NOT NULL,
    "rule" JSONB NOT NULL,
    "updated_by_user_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fee_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "biller_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_settings" (
    "key" VARCHAR(80) NOT NULL,
    "value" VARCHAR(120) NOT NULL,
    "description" VARCHAR(300) NOT NULL,
    "updated_by_user_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "business_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "billers_code_key" ON "billers"("code");

-- CreateIndex
CREATE INDEX "billers_active_category_idx" ON "billers"("is_active", "category");

-- CreateIndex
CREATE UNIQUE INDEX "biller_services_biller_code_key" ON "biller_services"("biller_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "fee_rules_category_key" ON "fee_rules"("category");

-- CreateIndex
CREATE INDEX "promotions_biller_window_idx" ON "promotions"("biller_id", "starts_at", "ends_at");

-- AddForeignKey
ALTER TABLE "biller_services" ADD CONSTRAINT "biller_services_biller_id_fkey" FOREIGN KEY ("biller_id") REFERENCES "billers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_biller_id_fkey" FOREIGN KEY ("biller_id") REFERENCES "billers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Business rules live in data, not code (requirements 3.3).
ALTER TABLE "biller_services"
    ADD CONSTRAINT "biller_services_amount_range_check" CHECK ("min_amount" > 0 AND "min_amount" <= "max_amount");
ALTER TABLE "promotions"
    ADD CONSTRAINT "promotions_window_check" CHECK ("starts_at" < "ends_at");

-- Reference data so a fresh `docker compose up` can be used without running the dev seed.
INSERT INTO "ledger_accounts" ("id", "code", "name", "category", "currency", "external_reference", "is_system") VALUES
    (gen_random_uuid(), 'system:system_funding:general', 'General funding', 'SYSTEM_FUNDING', 'EGP', 'GENERAL', true),
    (gen_random_uuid(), 'system:system_clearing:simulated_card_gateway', 'Simulated card clearing', 'SYSTEM_CLEARING', 'EGP', 'SIMULATED_CARD_GATEWAY', true),
    (gen_random_uuid(), 'system:fee_revenue:paylink', 'PayLink fee revenue', 'FEE_REVENUE', 'EGP', 'PAYLINK', true),
    (gen_random_uuid(), 'system:agent_commission_payable:paylink', 'Agent commission payable', 'AGENT_COMMISSION_PAYABLE', 'EGP', 'PAYLINK', true),
    (gen_random_uuid(), 'system:biller_payable:electroco', 'ElectroCo payable', 'BILLER_PAYABLE', 'EGP', 'ELECTROCO', true),
    (gen_random_uuid(), 'system:biller_payable:aquaco', 'AquaCo payable', 'BILLER_PAYABLE', 'EGP', 'AQUACO', true),
    (gen_random_uuid(), 'system:biller_payable:topupnet', 'TopUpNet payable', 'BILLER_PAYABLE', 'EGP', 'TOPUPNET', true)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "billers" ("id", "code", "name", "category", "integration_type", "updated_at") VALUES
    ('5d0c6f0e-0001-4000-8000-000000000001', 'ELECTROCO', 'ElectroCo', 'ELECTRICITY', 'REST_JSON', now()),
    ('5d0c6f0e-0001-4000-8000-000000000002', 'AQUACO', 'AquaCo', 'WATER', 'SOAP_XML', now()),
    ('5d0c6f0e-0001-4000-8000-000000000003', 'TOPUPNET', 'TopUpNet', 'MOBILE', 'ASYNC_CALLBACK', now());

INSERT INTO "biller_services" ("id", "biller_id", "code", "name", "inquiry_required", "min_amount", "max_amount", "input_fields", "updated_at") VALUES
    ('5d0c6f0e-0002-4000-8000-000000000001', '5d0c6f0e-0001-4000-8000-000000000001', 'ELECTRICITY_BILL', 'Electricity bill', true, 5.00, 10000.00,
     '[{"name":"meterNumber","label":"Meter number","type":"string","pattern":"^[0-9]{5,12}$"}]', now()),
    ('5d0c6f0e-0002-4000-8000-000000000002', '5d0c6f0e-0001-4000-8000-000000000002', 'WATER_BILL', 'Water bill', true, 5.00, 10000.00,
     '[{"name":"accountNumber","label":"Water account number","type":"string","pattern":"^[0-9]{6,12}$"}]', now()),
    ('5d0c6f0e-0002-4000-8000-000000000003', '5d0c6f0e-0001-4000-8000-000000000003', 'MOBILE_TOPUP', 'Mobile top-up', false, 5.00, 10000.00,
     '[{"name":"mobileNumber","label":"Mobile number","type":"string","pattern":"^01[0125][0-9]{8}$"}]', now());

INSERT INTO "fee_rules" ("id", "category", "rule", "updated_at") VALUES
    (gen_random_uuid(), 'ELECTRICITY', '{"kind":"FIXED","amount":"2.50"}', now()),
    (gen_random_uuid(), 'WATER', '{"kind":"FIXED","amount":"2.50"}', now()),
    (gen_random_uuid(), 'MOBILE', '{"kind":"PERCENTAGE","percent":"1.5","minimum":"1.00"}', now()),
    (gen_random_uuid(), 'INTERNET', '{"kind":"TIERED","tiers":[{"upTo":"200.00","fee":"2.00"},{"upTo":null,"fee":"4.00"}]}', now());

INSERT INTO "business_settings" ("key", "value", "description", "updated_at") VALUES
    ('DAILY_LIMIT_BASIC', '5000.00', 'Daily payment limit for BASIC customers (EGP)', now()),
    ('DAILY_LIMIT_VERIFIED', '30000.00', 'Daily payment limit for VERIFIED customers (EGP)', now()),
    ('PAYMENT_MIN_AMOUNT', '5.00', 'Minimum single payment amount (EGP)', now()),
    ('PAYMENT_MAX_AMOUNT', '10000.00', 'Maximum single payment amount (EGP)', now()),
    ('AGENT_COMMISSION_RATE', '0.40', 'Share of the service fee paid to the agent', now()),
    ('VELOCITY_MAX_PAYMENTS', '5', 'Payments allowed inside the velocity window', now()),
    ('VELOCITY_WINDOW_SECONDS', '60', 'Velocity window length in seconds', now()),
    ('VELOCITY_BLOCK_MINUTES', '10', 'How long a velocity block lasts', now()),
    ('BILLER_TIMEOUT_SECONDS', '10', 'Live biller timeout before a payment becomes UNKNOWN', now()),
    ('CALLBACK_WAIT_MINUTES', '30', 'TopUpNet callback wait before UNKNOWN', now()),
    ('UNKNOWN_REQUERY_MINUTES', '1,5,15', 'Re-query schedule for UNKNOWN payments', now()),
    ('NOTIFICATION_MAX_RETRIES', '3', 'SMS retries before marking undelivered', now());
