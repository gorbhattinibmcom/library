import { Role } from '@prisma/client';

/** The authenticated principal attached to `req.user` by the JWT strategy. */
export interface AuthUser {
  id: string;
  role: Role;
}

export interface JwtPayload {
  sub: string;
  role: Role;
}
