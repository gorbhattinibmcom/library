# Security review – OWASP API Security Top 10 (2023)

Scope: the code in this repository. Status: **Mitigated** = implemented and covered by tests; **Accepted** = known trade-off; **Deployment** = depends on how you run it.

| # | Risk | Status | How it is handled |
|---|---|---|---|
| API1 | Broken object level authorization | Mitigated | Every customer resource is queried by `id` **and** `userId` (orders, cart, addresses), so another user's object is a 404. Reviews: only the owner can edit; the owner or an admin can delete (403 otherwise). Tests: `orders`, `reviews`, `auth` suites. |
| API2 | Broken authentication | Mitigated | argon2id password hashing; 15-minute access JWT (`sub`, `role`); opaque refresh tokens stored **hashed**, rotated on every use, with family-wide revocation on reuse. Login does an argon2 verify even for unknown emails (no timing oracle). `/auth/*` is throttled to 10 req/min/IP. Tampered or wrong-scheme tokens return 401. |
| API3 | Broken object property level authorization | Mitigated | Global `ValidationPipe` with `whitelist` + `forbidNonWhitelisted`: unknown fields (e.g. `role`, `stock`, `priceCents` on orders) are rejected, not ignored. Registration always creates a `CUSTOMER`. Responses use explicit select/view mappers, so `passwordHash`, token hashes and reviewer emails are never returned. |
| API4 | Unrestricted resource consumption | Mitigated | Global throttler (120/min/IP) and a stricter one on `/auth/*`; pagination capped at 100; search query capped at 100 chars and 1000 ranked candidates; express body limit (100 KB); cart line and review field length limits. Behind a proxy set `TRUST_PROXY` so limits are per client. Throttling is in-memory per instance: use a shared store (e.g. Redis) if you run several replicas. |
| API5 | Broken function level authorization | Mitigated | `JwtAuthGuard` is global (routes are private unless marked `@Public()`), and every `/admin/*` controller has class-level `@Roles(ADMIN)`. An RBAC test calls every admin route with no token (401) and a customer token (403). Admins cannot be created through the API. |
| API6 | Unrestricted access to sensitive business flows | Mitigated | Checkout is all-or-nothing and race-safe (conditional stock update; double-submit creates one order). Payments require an `Idempotency-Key`; a partial unique index allows one active payment per order. Reviews need a verified `DELIVERED` purchase, once per book. Accepted: no CAPTCHA / bot detection, and unpaid orders do not expire (they hold stock until cancelled). |
| API7 | Server side request forgery | N/A | The API makes no outbound requests from user-supplied URLs (`coverUrl` is stored, never fetched). |
| API8 | Security misconfiguration | Mitigated | `helmet` headers, CORS allow-list (`CORS_ORIGINS`, no wildcard), `x-powered-by` removed, env validated at startup (short secrets rejected), non-root container user, no stack traces in responses (unknown errors return a generic 500). Deployment: terminate TLS in front of the API, and change the dev secrets in `docker-compose.yml`. Swagger is served at `/api/docs`; restrict it at the proxy in production if needed. |
| API9 | Improper inventory management | Mitigated | Single versioned prefix `/api/v1`; every route is listed in `README.md` and generated into Swagger from code. |
| API10 | Unsafe consumption of APIs | Mitigated | The only inbound third-party call is the payment webhook: HMAC-SHA256 over `timestamp.rawBody`, constant-time comparison, 5-minute replay window, payload validated **after** the signature check, idempotent handling, and a late success for an already cancelled order is refunded automatically. |

## Other controls

- **Injection:** all queries are Prisma or parameterised `$queryRaw` / tagged templates; no string-built SQL with user input. Search input is bound as a parameter and LIKE metacharacters are escaped (tested with an injection string).
- **Secrets:** read only from the environment; `.env` is git-ignored; `.env.example` holds placeholders. The JWT secret must be ≥ 32 characters and the webhook secret ≥ 16.
- **Logging:** structured JSON (pino) with a request id; `Authorization`, `Cookie`, `Set-Cookie` and `X-Signature` headers are redacted. Request bodies (passwords, tokens) are not logged.
- **Data integrity:** CHECK constraints (`stock >= 0`, `quantity > 0`, `rating 1..5`), unique constraints, transactions for every multi-step write, optimistic locking on order status.
- **Dependencies:** run `npm audit` in CI/CD as part of your release process.

## Known limitations / accepted risks

1. `POST /auth/register` returns 409 for an existing email, which lets a caller test whether an email is registered. The register and login endpoints are throttled to limit enumeration at scale.
2. Access tokens cannot be revoked before expiry (15 minutes); refresh tokens can.
3. The payment provider is a mock. A real provider needs its own signature scheme and credentials.
4. In-memory rate limiting (see API4).
