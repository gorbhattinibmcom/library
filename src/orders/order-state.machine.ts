import { HttpStatus } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { AppException } from '../common/errors/app.exception';

/** Who is asking for the transition. SYSTEM = payment events. */
export type Actor = 'CUSTOMER' | 'ADMIN' | 'SYSTEM';

/**
 * PENDING ──pay──▶ PAID ──▶ SHIPPED ──▶ DELIVERED
 *    │               │         │            │
 *    └─▶ CANCELLED ◀─┘         └──▶ REFUNDED ◀┘   (PAID ─▶ REFUNDED too)
 *
 * CANCELLED and REFUNDED are terminal.
 */
const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderStatus, Actor[]>>> = {
  PENDING: {
    PAID: ['SYSTEM'],
    CANCELLED: ['CUSTOMER', 'ADMIN'],
  },
  PAID: {
    SHIPPED: ['ADMIN'],
    CANCELLED: ['ADMIN'],
    REFUNDED: ['ADMIN'],
  },
  SHIPPED: {
    DELIVERED: ['ADMIN'],
    REFUNDED: ['ADMIN'],
  },
  DELIVERED: {
    REFUNDED: ['ADMIN'],
  },
  CANCELLED: {},
  REFUNDED: {},
};

export function canTransition(from: OrderStatus, to: OrderStatus, actor: Actor): boolean {
  return TRANSITIONS[from][to]?.includes(actor) ?? false;
}

export function allowedTransitions(from: OrderStatus, actor: Actor): OrderStatus[] {
  return (Object.keys(TRANSITIONS[from]) as OrderStatus[]).filter((to) =>
    canTransition(from, to, actor),
  );
}

export function assertTransition(from: OrderStatus, to: OrderStatus, actor: Actor): void {
  if (!canTransition(from, to, actor)) {
    throw new AppException(
      HttpStatus.CONFLICT,
      'INVALID_STATE_TRANSITION',
      `Order cannot move from ${from} to ${to}`,
      { from, to, allowed: allowedTransitions(from, actor) },
    );
  }
}
