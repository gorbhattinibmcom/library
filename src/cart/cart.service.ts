import { Injectable } from '@nestjs/common';
import { conflict, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CART_INCLUDE, CartView, toCartView } from './cart.view';
import { AddCartItemDto, UpdateCartItemDto } from './dto/cart.dto';

@Injectable()
export class CartService {
  constructor(private readonly prisma: PrismaService) {}

  async get(userId: string): Promise<CartView> {
    const cart = await this.prisma.cart.findUnique({ where: { userId }, include: CART_INCLUDE });
    return toCartView(cart);
  }

  async addItem(userId: string, dto: AddCartItemDto): Promise<CartView> {
    const book = await this.prisma.book.findFirst({ where: { id: dto.bookId, deletedAt: null } });
    if (!book) throw notFound('Book');

    const cart = await this.ensureCart(userId);
    const existing = await this.prisma.cartItem.findUnique({
      where: { cartId_bookId: { cartId: cart.id, bookId: book.id } },
    });
    await this.assertSingleCurrency(cart.id, book.currency);

    const quantity = (existing?.quantity ?? 0) + dto.quantity;
    this.assertStock(book, quantity);

    await this.prisma.cartItem.upsert({
      where: { cartId_bookId: { cartId: cart.id, bookId: book.id } },
      update: { quantity },
      create: { cartId: cart.id, bookId: book.id, quantity },
    });
    return this.get(userId);
  }

  async updateItem(userId: string, bookId: string, dto: UpdateCartItemDto): Promise<CartView> {
    const item = await this.findItem(userId, bookId);
    const book = await this.prisma.book.findFirst({ where: { id: bookId, deletedAt: null } });
    if (!book) throw conflict('BOOK_UNAVAILABLE', 'This book is no longer available');
    this.assertStock(book, dto.quantity);
    await this.prisma.cartItem.update({ where: { id: item.id }, data: { quantity: dto.quantity } });
    return this.get(userId);
  }

  async removeItem(userId: string, bookId: string): Promise<CartView> {
    const item = await this.findItem(userId, bookId);
    await this.prisma.cartItem.delete({ where: { id: item.id } });
    return this.get(userId);
  }

  async clear(userId: string): Promise<void> {
    await this.prisma.cartItem.deleteMany({ where: { cart: { userId } } });
  }

  // ---------- internals ----------

  private ensureCart(userId: string) {
    return this.prisma.cart.upsert({ where: { userId }, update: {}, create: { userId } });
  }

  private async findItem(userId: string, bookId: string) {
    const item = await this.prisma.cartItem.findFirst({ where: { bookId, cart: { userId } } });
    if (!item) throw notFound('Cart item');
    return item;
  }

  private assertStock(book: { id: string; title: string; stock: number }, quantity: number) {
    if (quantity > book.stock) {
      throw conflict(
        'INSUFFICIENT_STOCK',
        `Only ${book.stock} copies of "${book.title}" available`,
        {
          bookId: book.id,
          requested: quantity,
          available: book.stock,
        },
      );
    }
  }

  /** A cart (and therefore an order) holds a single currency. */
  private async assertSingleCurrency(cartId: string, currency: string) {
    const other = await this.prisma.cartItem.findFirst({
      where: { cartId, book: { currency: { not: currency } } },
      select: { id: true },
    });
    if (other) {
      throw conflict('CURRENCY_MISMATCH', 'All items in a cart must use the same currency', {
        currency,
      });
    }
  }
}
