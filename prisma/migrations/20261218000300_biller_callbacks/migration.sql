-- CreateTable
CREATE TABLE "biller_callbacks" (
    "id" UUID NOT NULL,
    "biller_code" VARCHAR(40) NOT NULL,
    "payment_reference" VARCHAR(80) NOT NULL,
    "outcome" VARCHAR(20) NOT NULL,
    "biller_reference" VARCHAR(80),
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "biller_callbacks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "biller_callbacks_biller_reference_outcome_key" ON "biller_callbacks"("biller_code", "payment_reference", "outcome");

