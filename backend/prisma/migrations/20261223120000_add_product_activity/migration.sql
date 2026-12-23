-- CreateTable
CREATE TABLE "ProductActivity" (
    "id" SERIAL NOT NULL,
    "eventId" VARCHAR(64) NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "productId" INTEGER,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "source" VARCHAR(20),
    "name" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductActivity_eventId_key" ON "ProductActivity"("eventId");

-- CreateIndex
CREATE INDEX "ProductActivity_occurredAt_idx" ON "ProductActivity"("occurredAt");
