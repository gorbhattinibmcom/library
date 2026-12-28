import { OrderStatus } from '@prisma/client';
import { Actor, allowedTransitions, assertTransition, canTransition } from './order-state.machine';

const ALL: OrderStatus[] = ['PENDING', 'PAID', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'];
const ACTORS: Actor[] = ['CUSTOMER', 'ADMIN', 'SYSTEM'];

// Every permitted (from, to, actor) triple. Anything not listed here must be rejected.
const ALLOWED = new Set([
  'PENDING>PAID:SYSTEM',
  'PENDING>CANCELLED:CUSTOMER',
  'PENDING>CANCELLED:ADMIN',
  'PAID>SHIPPED:ADMIN',
  'PAID>CANCELLED:ADMIN',
  'PAID>REFUNDED:ADMIN',
  'SHIPPED>DELIVERED:ADMIN',
  'SHIPPED>REFUNDED:ADMIN',
  'DELIVERED>REFUNDED:ADMIN',
]);

describe('order state machine', () => {
  it('permits exactly the documented transitions (full matrix)', () => {
    for (const from of ALL) {
      for (const to of ALL) {
        for (const actor of ACTORS) {
          expect({ from, to, actor, ok: canTransition(from, to, actor) }).toEqual({
            from,
            to,
            actor,
            ok: ALLOWED.has(`${from}>${to}:${actor}`),
          });
        }
      }
    }
  });

  it('treats CANCELLED and REFUNDED as terminal', () => {
    for (const actor of ACTORS) {
      expect(allowedTransitions('CANCELLED', actor)).toEqual([]);
      expect(allowedTransitions('REFUNDED', actor)).toEqual([]);
    }
  });

  it('never lets a customer ship, deliver, refund or cancel a paid order', () => {
    expect(canTransition('PAID', 'CANCELLED', 'CUSTOMER')).toBe(false);
    expect(canTransition('PAID', 'SHIPPED', 'CUSTOMER')).toBe(false);
    expect(canTransition('SHIPPED', 'DELIVERED', 'CUSTOMER')).toBe(false);
  });

  it('only the payment system can mark an order PAID', () => {
    expect(canTransition('PENDING', 'PAID', 'ADMIN')).toBe(false);
    expect(canTransition('PENDING', 'PAID', 'CUSTOMER')).toBe(false);
  });

  it('lists allowed targets per actor', () => {
    expect(allowedTransitions('PAID', 'ADMIN').sort()).toEqual([
      'CANCELLED',
      'REFUNDED',
      'SHIPPED',
    ]);
    expect(allowedTransitions('PENDING', 'CUSTOMER')).toEqual(['CANCELLED']);
  });

  it('assertTransition throws a 409 INVALID_STATE_TRANSITION with details', () => {
    expect(() => assertTransition('DELIVERED', 'PAID', 'SYSTEM')).toThrow(
      expect.objectContaining({
        code: 'INVALID_STATE_TRANSITION',
        details: { from: 'DELIVERED', to: 'PAID', allowed: [] },
      }),
    );
    expect(() => assertTransition('PENDING', 'CANCELLED', 'CUSTOMER')).not.toThrow();
  });
});
