import { Prisma } from '@prisma/client';

/** Public projection of a user; never includes passwordHash. */
export const userSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  createdAt: true,
} satisfies Prisma.UserSelect;
