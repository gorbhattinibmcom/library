import { OrderStatus } from '@prisma/client';
import { assertTransition, canTransition, ORDER_TRANSITIONS } from './order-state.machine';

const ALL = Object.values(OrderStatus);

const LEGAL: Array<[OrderStatus, OrderStatus]> = [
  ['PENDING', 'PAID'],
  ['PENDING', 'CANCELLED'],
  ['PAID', 'SHIPPED'],
  ['PAID', 'CANCELLED'],
  ['PAID', 'REFUNDED'],
  ['SHIPPED', 'DELIVERED'],
  ['DELIVERED', 'REFUNDED'],
];

describe('order state machine', () => {
  it.each(LEGAL)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => assertTransition(from, to)).not.toThrow();
  });

  it('rejects every other transition', () => {
    const legal = new Set(LEGAL.map(([f, t]) => `${f}>${t}`));
    for (const from of ALL) {
      for (const to of ALL) {
        if (legal.has(`${from}>${to}`)) continue;
        expect(canTransition(from, to)).toBe(false);
        expect(() => assertTransition(from, to)).toThrow(/Cannot change order status/);
      }
    }
  });

  it('treats CANCELLED and REFUNDED as terminal', () => {
    expect(ORDER_TRANSITIONS.CANCELLED).toEqual([]);
    expect(ORDER_TRANSITIONS.REFUNDED).toEqual([]);
  });

  it('cannot skip steps (PENDING -> SHIPPED, PAID -> DELIVERED)', () => {
    expect(canTransition('PENDING', 'SHIPPED')).toBe(false);
    expect(canTransition('PAID', 'DELIVERED')).toBe(false);
  });

  it('reports the allowed targets in the error', () => {
    try {
      assertTransition('SHIPPED', 'PAID');
      fail('expected throw');
    } catch (e: any) {
      expect(e.code).toBe('INVALID_TRANSITION');
      expect(e.details).toMatchObject({ from: 'SHIPPED', to: 'PAID', allowed: ['DELIVERED'] });
      expect(e.getStatus()).toBe(409);
    }
  });
});
