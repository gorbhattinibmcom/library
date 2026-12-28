-- At most one *active* (PENDING or SUCCEEDED) payment per order. This is what makes concurrent
-- "pay" requests with different idempotency keys safe: the second insert fails instead of
-- double-charging. FAILED and REFUNDED payments do not block a retry.
CREATE UNIQUE INDEX "payments_one_active_per_order"
  ON "payments" ("orderId")
  WHERE "status" IN ('PENDING', 'SUCCEEDED');
