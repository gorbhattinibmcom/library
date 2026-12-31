-- Data-integrity rules and search indexes that Prisma's schema language cannot express.

-- Last line of defense against overselling and bad data.
ALTER TABLE "Book" ADD CONSTRAINT "Book_stock_nonneg" CHECK ("stock" >= 0);
ALTER TABLE "Book" ADD CONSTRAINT "Book_price_nonneg" CHECK ("priceCents" >= 0);
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "Review" ADD CONSTRAINT "Review_rating_range" CHECK ("rating" BETWEEN 1 AND 5);

-- At most one live payment (pending or succeeded) per order.
CREATE UNIQUE INDEX "Payment_one_active_per_order"
  ON "Payment" ("orderId")
  WHERE "status" IN ('PENDING', 'SUCCEEDED');

-- Full-text search on title+ISBN and author name. Queries must use these exact expressions.
CREATE INDEX "Book_fts_idx"
  ON "Book" USING GIN (to_tsvector('simple', "title" || ' ' || "isbn"));
CREATE INDEX "Author_fts_idx"
  ON "Author" USING GIN (to_tsvector('simple', "name"));
