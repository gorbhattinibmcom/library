import { Injectable } from '@nestjs/common';
import { StockReason } from '@prisma/client';
import { conflict, notFound } from '../common/errors/app.exception';
import { Tx } from '../common/prisma/prisma.service';

export interface StockItem {
  bookId: string;
  quantity: number;
}

/**
 * The only code allowed to change `Book.stock`.
 *
 * Overselling is prevented by a single conditional UPDATE (`stock >= qty`): Postgres takes a row
 * lock for the update, so concurrent checkouts of the same book serialize on that row, and the
 * loser sees 0 affected rows. The `stock >= 0` CHECK constraint is a second line of defence.
 */
@Injectable()
export class InventoryService {
  /** Decrements stock for every item. Throws INSUFFICIENT_STOCK (409) if any item can't be covered. */
  async reserve(tx: Tx, items: StockItem[], orderId: string): Promise<void> {
    // Lock rows in a deterministic order so two checkouts can never deadlock each other.
    for (const { bookId, quantity } of this.merge(items)) {
      await this.decrement(tx, bookId, quantity);
      await this.record(tx, bookId, -quantity, StockReason.CHECKOUT, orderId);
    }
  }

  /** Returns stock for every item (order cancellation). */
  async release(tx: Tx, items: StockItem[], orderId: string): Promise<void> {
    for (const { bookId, quantity } of this.merge(items)) {
      await this.increment(tx, bookId, quantity);
      await this.record(tx, bookId, quantity, StockReason.CANCEL, orderId);
    }
  }

  /** Manual correction by an admin (positive or negative). Returns the new stock level. */
  async adjust(tx: Tx, bookId: string, delta: number, reason: StockReason): Promise<number> {
    if (delta < 0) await this.decrement(tx, bookId, -delta);
    else await this.increment(tx, bookId, delta);
    await this.record(tx, bookId, delta, reason);
    const book = await tx.book.findUniqueOrThrow({
      where: { id: bookId },
      select: { stock: true },
    });
    return book.stock;
  }

  /** Merges duplicate book ids and sorts by id. */
  merge(items: StockItem[]): StockItem[] {
    const totals = new Map<string, number>();
    for (const { bookId, quantity } of items) {
      totals.set(bookId, (totals.get(bookId) ?? 0) + quantity);
    }
    return [...totals.entries()]
      .map(([bookId, quantity]) => ({ bookId, quantity }))
      .sort((a, b) => a.bookId.localeCompare(b.bookId));
  }

  private async decrement(tx: Tx, bookId: string, qty: number) {
    const affected = await tx.$executeRaw`
      UPDATE "books" SET "stock" = "stock" - ${qty}, "updatedAt" = now()
      WHERE "id" = ${bookId}::uuid AND "deletedAt" IS NULL AND "stock" >= ${qty}`;
    if (affected === 1) return;
    const book = await tx.book.findFirst({
      where: { id: bookId, deletedAt: null },
      select: { stock: true, title: true },
    });
    if (!book) throw notFound('Book');
    throw conflict('INSUFFICIENT_STOCK', `Insufficient stock for "${book.title}"`, {
      bookId,
      requested: qty,
      available: book.stock,
    });
  }

  private async increment(tx: Tx, bookId: string, qty: number) {
    // Also applies to soft-deleted books so cancelled orders always get their stock back.
    const affected = await tx.$executeRaw`
      UPDATE "books" SET "stock" = "stock" + ${qty}, "updatedAt" = now()
      WHERE "id" = ${bookId}::uuid`;
    if (affected === 0) throw notFound('Book');
  }

  private record(tx: Tx, bookId: string, delta: number, reason: StockReason, orderId?: string) {
    return tx.stockMovement.create({ data: { bookId, delta, reason, orderId } });
  }
}
