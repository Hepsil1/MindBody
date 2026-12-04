-- Height (зріст) as a third variant axis next to size and colour. All additive and
-- nullable/defaulted: existing products, orders and subscriptions are untouched.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "heights" TEXT;
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "height" TEXT;
ALTER TABLE "StockSubscription" ADD COLUMN IF NOT EXISTS "height" TEXT NOT NULL DEFAULT '';

-- A back-in-stock subscription is now per size AND height.
DROP INDEX IF EXISTS "StockSubscription_productId_size_color_email_key";
CREATE UNIQUE INDEX IF NOT EXISTS "StockSubscription_productId_size_color_height_email_key"
    ON "StockSubscription"("productId", "size", "color", "height", "email");
