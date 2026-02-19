-- CreateTable
CREATE TABLE "VariantSalesCache" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "salesData" TEXT NOT NULL,
    "cachedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "VariantSalesCache_shop_productId_key" ON "VariantSalesCache"("shop", "productId");
