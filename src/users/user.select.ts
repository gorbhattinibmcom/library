import { Prisma } from '@prisma/client';

/** Fields of User that are safe to return to clients (never the password hash). */
export const USER_SELECT = {
  id: true,
  email: true,
  role: true,
  firstName: true,
  lastName: true,
  createdAt: true,
} satisfies Prisma.UserSelect;
