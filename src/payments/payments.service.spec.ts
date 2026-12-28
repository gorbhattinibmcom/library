import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { PaymentsService } from './payments.service';

const KEY = 'idem-key-0001';

function setup() {
  const tx = {
    payment: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'p1', orderId: 'o1', providerRef: 'mock_ref' }),
    },
    order: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'o1', status: OrderStatus.PENDING }),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: any) => fn(tx)),
    order: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'o1', status: 'PENDING', totalCents: 1100, currency: 'USD' }),
    },
    payment: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'p1', amountCents: 1100, currency: 'USD' }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'p1',
        status: 'PENDING',
        amountCents: 1100,
        currency: 'USD',
        failureReason: null,
        providerRef: 'mock_ref',
        order: { id: 'o1', status: 'PENDING' },
      }),
    },
  };
  const orders = { transition: jest.fn() };
  const refunds = { refundPayment: jest.fn() };
  const provider = {
    name: 'mock',
    charge: jest.fn().mockResolvedValue({ providerRef: 'mock_ref', status: 'PENDING' }),
    refund: jest.fn(),
  };
  const service = new PaymentsService(
    prisma as any,
    orders as any,
    refunds as any,
    provider as any,
  );
  return { tx, prisma, orders, refunds, provider, service };
}

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });

describe('PaymentsService.pay', () => {
  it.each([undefined, '', 'short', 'has spaces in it!', 'x'.repeat(129)])(
    'rejects an invalid Idempotency-Key %p',
    async (key) => {
      const { service, prisma } = setup();
      await expect(
        service.pay('u1', 'o1', key, { paymentMethod: 'mock_async' }),
      ).rejects.toMatchObject({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      });
      expect(prisma.order.findFirst).not.toHaveBeenCalled();
    },
  );

  it('404s for an order the caller does not own', async () => {
    const { service, prisma } = setup();
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(
      service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(prisma.order.findFirst).toHaveBeenCalledWith({ where: { id: 'o1', userId: 'u1' } });
  });

  it('replays a stored result without charging again', async () => {
    const { service, prisma, provider } = setup();
    prisma.payment.findUnique.mockResolvedValue({ id: 'p1', orderId: 'o1', amountCents: 1100 });
    const res = await service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' });
    expect(res.replayed).toBe(true);
    expect(provider.charge).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it('rejects a key previously used for another order or amount with 422', async () => {
    const { service, prisma } = setup();
    prisma.payment.findUnique.mockResolvedValue({ id: 'p9', orderId: 'other', amountCents: 1100 });
    await expect(
      service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' }),
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
      status: 422,
    });
    prisma.payment.findUnique.mockResolvedValue({ id: 'p9', orderId: 'o1', amountCents: 999 });
    await expect(
      service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' }),
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  it('refuses to pay an order that is not PENDING', async () => {
    const { service, prisma } = setup();
    prisma.order.findFirst.mockResolvedValue({ id: 'o1', status: 'CANCELLED', totalCents: 1100 });
    await expect(
      service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' }),
    ).rejects.toMatchObject({
      code: 'ORDER_NOT_PAYABLE',
    });
  });

  it('reports PAYMENT_IN_PROGRESS when another active payment blocks the insert', async () => {
    const { service, prisma, provider } = setup();
    prisma.payment.create.mockRejectedValue(p2002());
    await expect(
      service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' }),
    ).rejects.toMatchObject({
      code: 'PAYMENT_IN_PROGRESS',
    });
    expect(provider.charge).not.toHaveBeenCalled();
  });

  it('treats a lost race on the same key as a replay', async () => {
    const { service, prisma } = setup();
    prisma.payment.create.mockRejectedValue(p2002());
    prisma.payment.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'p1', orderId: 'o1', amountCents: 1100 });
    const res = await service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' });
    expect(res.replayed).toBe(true);
  });

  it('charges the order total with the idempotency key and leaves async payments PENDING', async () => {
    const { service, provider, orders, prisma } = setup();
    const res = await service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_async' });
    expect(provider.charge).toHaveBeenCalledWith({
      orderId: 'o1',
      amountCents: 1100,
      currency: 'USD',
      idempotencyKey: KEY,
      paymentMethod: 'mock_async',
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { providerRef: 'mock_ref' },
    });
    expect(orders.transition).not.toHaveBeenCalled();
    expect(res.replayed).toBe(false);
  });

  it('marks the order PAID on an immediate success', async () => {
    const { service, provider, orders, tx } = setup();
    provider.charge.mockResolvedValue({ providerRef: 'mock_ref', status: 'SUCCEEDED' });
    await service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_success' });
    expect(orders.transition).toHaveBeenCalledWith('o1', OrderStatus.PAID, 'SYSTEM', tx);
  });

  it('records a decline as FAILED and leaves the order alone', async () => {
    const { service, provider, orders, prisma } = setup();
    provider.charge.mockResolvedValue({
      providerRef: 'r',
      status: 'FAILED',
      failureReason: 'card_declined',
    });
    await service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_decline' });
    expect(prisma.payment.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', status: PaymentStatus.PENDING },
      data: { status: PaymentStatus.FAILED, failureReason: 'card_declined' },
    });
    expect(orders.transition).not.toHaveBeenCalled();
  });

  it('refunds and reports ORDER_NOT_PAYABLE when the order was cancelled during payment', async () => {
    const { service, provider, tx, refunds } = setup();
    provider.charge.mockResolvedValue({ providerRef: 'mock_ref', status: 'SUCCEEDED' });
    tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: OrderStatus.CANCELLED });
    await expect(
      service.pay('u1', 'o1', KEY, { paymentMethod: 'mock_success' }),
    ).rejects.toMatchObject({
      code: 'ORDER_NOT_PAYABLE',
    });
    expect(refunds.refundPayment).toHaveBeenCalledWith(tx, 'p1', 'mock_ref');
  });
});

describe('PaymentsService.handleWebhook', () => {
  const event = (type: 'payment.succeeded' | 'payment.failed', failureReason?: string) => ({
    type,
    data: { providerRef: 'mock_ref', failureReason },
  });

  it('404s for an unknown provider reference', async () => {
    const { service, prisma } = setup();
    prisma.payment.findFirst.mockResolvedValue(null);
    await expect(service.handleWebhook(event('payment.succeeded'))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { provider: 'mock', providerRef: 'mock_ref' },
    });
  });

  it('success: PENDING payment is confirmed and the order becomes PAID', async () => {
    const { service, prisma, orders, tx } = setup();
    prisma.payment.findFirst.mockResolvedValue({ id: 'p1' });
    expect(await service.handleWebhook(event('payment.succeeded'))).toEqual({
      received: true,
      outcome: 'PAID',
    });
    expect(orders.transition).toHaveBeenCalledWith('o1', OrderStatus.PAID, 'SYSTEM', tx);
  });

  it('success repeated: DUPLICATE and nothing else happens', async () => {
    const { service, prisma, orders, tx } = setup();
    prisma.payment.findFirst.mockResolvedValue({ id: 'p1' });
    tx.payment.updateMany.mockResolvedValue({ count: 0 });
    expect(await service.handleWebhook(event('payment.succeeded'))).toEqual({
      received: true,
      outcome: 'DUPLICATE',
    });
    expect(orders.transition).not.toHaveBeenCalled();
  });

  it('success for a cancelled order: payment is refunded', async () => {
    const { service, prisma, tx, refunds, orders } = setup();
    prisma.payment.findFirst.mockResolvedValue({ id: 'p1' });
    tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: OrderStatus.CANCELLED });
    expect((await service.handleWebhook(event('payment.succeeded'))).outcome).toBe('REFUNDED');
    expect(refunds.refundPayment).toHaveBeenCalled();
    expect(orders.transition).not.toHaveBeenCalled();
  });

  it('failure: marks a PENDING payment FAILED, ignores one that already settled', async () => {
    const { service, prisma } = setup();
    prisma.payment.findFirst.mockResolvedValue({ id: 'p1' });
    expect((await service.handleWebhook(event('payment.failed', 'nsf'))).outcome).toBe('FAILED');
    prisma.payment.updateMany.mockResolvedValue({ count: 0 });
    expect((await service.handleWebhook(event('payment.failed'))).outcome).toBe('IGNORED');
  });
});
