import { Prisma } from '@prisma/client';
import { PaymentsService } from './payments.service';

const uniqueError = () =>
  new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });

const paymentRow = (over: Partial<any> = {}) => ({
  id: 'p1',
  orderId: 'o1',
  idempotencyKey: 'key-12345678',
  provider: 'mock',
  providerRef: null,
  status: 'PENDING',
  amountCents: 1000,
  currency: 'USD',
  createdAt: new Date(),
  order: { userId: 'u1' },
  ...over,
});

function build() {
  const tx: any = {
    processedWebhookEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    payment: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}) },
    order: { findUniqueOrThrow: jest.fn() },
  };
  const prisma: any = {
    payment: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    order: { findFirst: jest.fn() },
    $transaction: jest.fn((fn: any) => fn(tx)),
  };
  const orders = { transition: jest.fn().mockResolvedValue({}), issueRefunds: jest.fn() };
  const provider = {
    name: 'mock',
    createPayment: jest.fn().mockResolvedValue({ providerRef: 'ref-1' }),
    refund: jest.fn(),
  };
  const service = new PaymentsService(prisma, orders as any, provider as any);
  return { tx, prisma, orders, provider, service };
}

describe('PaymentsService.pay', () => {
  it('creates a payment for the order total and stores the provider reference', async () => {
    const { prisma, provider, service } = build();
    prisma.payment.findUnique.mockResolvedValue(null);
    prisma.order.findFirst.mockResolvedValue({
      id: 'o1',
      status: 'PENDING',
      totalCents: 1000,
      currency: 'USD',
    });
    prisma.payment.create.mockResolvedValue(paymentRow());
    prisma.payment.update.mockResolvedValue(paymentRow({ providerRef: 'ref-1' }));
    const res = await service.pay('u1', 'o1', 'key-12345678');
    expect(res.replayed).toBe(false);
    expect(res.payment.providerRef).toBe('ref-1');
    expect(prisma.payment.create.mock.calls[0][0].data).toMatchObject({
      amountCents: 1000,
      idempotencyKey: 'key-12345678',
    });
    expect(provider.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'key-12345678' }),
    );
  });

  it('replays an existing payment for the same key without calling the provider', async () => {
    const { prisma, provider, service } = build();
    prisma.payment.findUnique.mockResolvedValue(paymentRow({ providerRef: 'ref-1' }));
    const res = await service.pay('u1', 'o1', 'key-12345678');
    expect(res.replayed).toBe(true);
    expect(provider.createPayment).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it('refuses a key that belongs to another order or user', async () => {
    const { prisma, service } = build();
    prisma.payment.findUnique.mockResolvedValue(paymentRow());
    await expect(service.pay('u1', 'other-order', 'key-12345678')).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    await expect(service.pay('intruder', 'o1', 'key-12345678')).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  it('404s for orders the caller does not own and 409s when not payable', async () => {
    const { prisma, service } = build();
    prisma.payment.findUnique.mockResolvedValue(null);
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(service.pay('u1', 'o1', 'key-12345678')).rejects.toMatchObject({ status: 404 });
    prisma.order.findFirst.mockResolvedValue({ id: 'o1', status: 'PAID' });
    await expect(service.pay('u1', 'o1', 'key-12345678')).rejects.toMatchObject({
      code: 'ORDER_NOT_PAYABLE',
    });
  });

  it('on a unique violation, replays the racing request with the same key', async () => {
    const { prisma, service } = build();
    prisma.payment.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(paymentRow());
    prisma.order.findFirst.mockResolvedValue({
      id: 'o1',
      status: 'PENDING',
      totalCents: 1000,
      currency: 'USD',
    });
    prisma.payment.create.mockRejectedValue(uniqueError());
    await expect(service.pay('u1', 'o1', 'key-12345678')).resolves.toMatchObject({
      replayed: true,
    });
  });

  it('on a unique violation with a different key, reports payment in progress', async () => {
    const { prisma, service } = build();
    prisma.payment.findUnique.mockResolvedValue(null);
    prisma.order.findFirst.mockResolvedValue({
      id: 'o1',
      status: 'PENDING',
      totalCents: 1000,
      currency: 'USD',
    });
    prisma.payment.create.mockRejectedValue(uniqueError());
    await expect(service.pay('u1', 'o1', 'key-12345678')).rejects.toMatchObject({
      code: 'PAYMENT_IN_PROGRESS',
    });
  });

  it('rethrows unexpected database errors', async () => {
    const { prisma, service } = build();
    prisma.payment.findUnique.mockResolvedValue(null);
    prisma.order.findFirst.mockResolvedValue({
      id: 'o1',
      status: 'PENDING',
      totalCents: 1000,
      currency: 'USD',
    });
    prisma.payment.create.mockRejectedValue(new Error('db down'));
    await expect(service.pay('u1', 'o1', 'key-12345678')).rejects.toThrow('db down');
  });

  it('marks the payment FAILED and returns 502 when the provider errors', async () => {
    const { prisma, provider, service } = build();
    prisma.payment.findUnique.mockResolvedValue(null);
    prisma.order.findFirst.mockResolvedValue({
      id: 'o1',
      status: 'PENDING',
      totalCents: 1000,
      currency: 'USD',
    });
    prisma.payment.create.mockResolvedValue(paymentRow());
    provider.createPayment.mockRejectedValue(new Error('timeout'));
    await expect(service.pay('u1', 'o1', 'key-12345678')).rejects.toMatchObject({
      status: 502,
      code: 'PAYMENT_PROVIDER_ERROR',
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'FAILED' },
    });
  });
});

describe('PaymentsService.handleWebhook', () => {
  const succeeded = { eventId: 'e1', type: 'payment.succeeded' as const, providerRef: 'ref-1' };
  const failed = { ...succeeded, type: 'payment.failed' as const };

  it('acknowledges duplicate events without touching anything', async () => {
    const { tx, orders, service } = build();
    tx.processedWebhookEvent.createMany.mockResolvedValue({ count: 0 });
    await expect(service.handleWebhook(succeeded)).resolves.toEqual({
      received: true,
      duplicate: true,
    });
    expect(tx.payment.findUnique).not.toHaveBeenCalled();
    expect(orders.transition).not.toHaveBeenCalled();
  });

  it('404s for unknown payments', async () => {
    const { tx, service } = build();
    tx.payment.findUnique.mockResolvedValue(null);
    await expect(service.handleWebhook(succeeded)).rejects.toMatchObject({ status: 404 });
  });

  it('success on a pending payment of a pending order marks both paid', async () => {
    const { tx, orders, service } = build();
    tx.payment.findUnique.mockResolvedValue(paymentRow({ providerRef: 'ref-1' }));
    tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'PENDING' });
    await expect(service.handleWebhook(succeeded)).resolves.toEqual({ received: true });
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'SUCCEEDED' },
    });
    expect(orders.transition).toHaveBeenCalledWith(tx, 'o1', 'PAID');
  });

  it('success for a cancelled order refunds instead of paying', async () => {
    const { tx, orders, service } = build();
    tx.payment.findUnique.mockResolvedValue(paymentRow({ providerRef: 'ref-1', status: 'FAILED' }));
    tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'CANCELLED' });
    await service.handleWebhook(succeeded);
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'REFUNDED' },
    });
    expect(orders.transition).not.toHaveBeenCalled();
    expect(orders.issueRefunds).toHaveBeenCalledWith([
      { providerRef: 'ref-1', amountCents: 1000, currency: 'USD' },
    ]);
  });

  it('ignores success events for payments already settled', async () => {
    const { tx, orders, service } = build();
    for (const status of ['SUCCEEDED', 'REFUNDED']) {
      tx.payment.findUnique.mockResolvedValue(paymentRow({ providerRef: 'ref-1', status }));
      await expect(service.handleWebhook(succeeded)).resolves.toEqual({
        received: true,
        ignored: true,
      });
    }
    expect(orders.transition).not.toHaveBeenCalled();
  });

  it('failure event fails only pending payments', async () => {
    const { tx, service } = build();
    tx.payment.findUnique.mockResolvedValue(paymentRow({ providerRef: 'ref-1' }));
    await expect(service.handleWebhook(failed)).resolves.toEqual({ received: true });
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'FAILED' },
    });

    tx.payment.update.mockClear();
    tx.payment.findUnique.mockResolvedValue(
      paymentRow({ providerRef: 'ref-1', status: 'SUCCEEDED' }),
    );
    await expect(service.handleWebhook(failed)).resolves.toEqual({ received: true, ignored: true });
    expect(tx.payment.update).not.toHaveBeenCalled();
  });
});
