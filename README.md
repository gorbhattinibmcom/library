# Bookstore Backend

REST API for an eCommerce bookstore: catalog and search, carts, orders with oversell-safe inventory, idempotent mock payments with a signed webhook, reviews, and an admin API.

**Stack:** Node.js 20 · TypeScript · NestJS 10 · PostgreSQL 16 · Prisma 5 · JWT (argon2id, rotating refresh tokens) · Jest + Supertest · Docker.

- Design and decisions: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Security review (OWASP API Top 10): [`docs/SECURITY.md`](docs/SECURITY.md)
- Interactive API docs (Swagger UI): `http://localhost:3000/api/docs`

## Quick start (Docker)

```bash
docker compose up --build -d api          # starts Postgres, applies migrations, starts the API
docker compose run --rm api node dist/prisma/seed.js   # optional: 62 books, 1 admin, 1 customer
curl http://localhost:3000/health
```

Seeded logins (override with `SEED_*` env vars): `admin@bookstore.local` / `ChangeMe!12345`, `customer@bookstore.local` / `Customer!12345`.
The compose file contains **development-only** secrets. Set `JWT_ACCESS_SECRET` and `PAYMENT_WEBHOOK_SECRET` in your shell or an `.env` file for anything else.

## Local development (without Docker for the API)

```bash
cp .env.example .env                 # adjust values; never commit .env
docker compose up -d db              # Postgres on :5432
npm ci
npx prisma migrate deploy
npm run seed
npm run start:dev
```

## Scripts

| Command | What it does |
|---|---|
| `npm run lint` / `npm run format` | ESLint / Prettier |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` / `npm run test:cov` | Unit tests (no DB) / with coverage thresholds (80% statements) |
| `npm run test:int` | Integration tests against a real Postgres (see below) |
| `npm run build` | Compile to `dist/` |
| `npm run migrate:deploy` / `npm run seed` | Apply migrations / load seed data |

### Integration tests

They need a throwaway Postgres on port 5433 (the suite refuses to run unless the database name contains `test`, because it truncates tables):

```bash
docker compose --profile test up -d db-test
npm run test:int          # migrations are applied by the suite; override with TEST_DATABASE_URL
```

## Configuration

All configuration comes from environment variables and is validated at startup (see [`.env.example`](.env.example) and `src/config/env.validation.ts`). The app fails fast if a required secret is missing or too short.

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | Postgres connection string | required |
| `JWT_ACCESS_SECRET` | ≥ 32 chars | required |
| `PAYMENT_WEBHOOK_SECRET` | ≥ 16 chars, HMAC key for webhooks | required |
| `CORS_ORIGINS` | Comma-separated allow-list | none (no cross-origin) |
| `THROTTLE_LIMIT` / `THROTTLE_AUTH_LIMIT` | Requests per minute per IP, general / `/auth/*` | 120 / 10 |
| `TRUST_PROXY` | Number of reverse proxies in front of the API | 0 |
| `TAX_RATE`, `SHIPPING_FLAT_CENTS`, `FREE_SHIPPING_THRESHOLD_CENTS`, `STORE_CURRENCY` | Pricing | 0.08, 599, 5000, USD |

## Architecture

```mermaid
flowchart LR
    Client[Web / Mobile client] -->|HTTPS JSON| API
    subgraph API[NestJS API]
        direction TB
        MW[Helmet · CORS · Throttler · Pino · ValidationPipe · ExceptionFilter]
        MW --> Auth[auth / users]
        MW --> Catalog[books · authors · categories]
        MW --> Cart[cart]
        MW --> Orders[orders]
        MW --> Pay[payments]
        MW --> Rev[reviews]
        MW --> Admin[admin]
        Orders --> Inv[inventory]
        Orders --> Pay
    end
    Pay -->|PaymentProvider| Mock[MockPaymentProvider]
    Mock -.signed webhook.-> Pay
    API --> PG[(PostgreSQL)]
```

Only `inventory` changes `Book.stock`. Overselling is prevented by a conditional `UPDATE … WHERE stock >= qty` inside the checkout transaction (row lock + `CHECK (stock >= 0)` backstop), so two concurrent checkouts of the last copy give exactly one success. Order status changes go through a pure state machine with optimistic locking.

### Data model

```mermaid
erDiagram
    USER ||--o{ ADDRESS : has
    USER ||--o{ REFRESH_TOKEN : owns
    USER ||--o| CART : has
    USER ||--o{ ORDER : places
    USER ||--o{ REVIEW : writes
    PUBLISHER ||--o{ BOOK : publishes
    BOOK }o--o{ AUTHOR : "BOOK_AUTHOR"
    BOOK }o--o{ CATEGORY : "BOOK_CATEGORY"
    CATEGORY ||--o{ CATEGORY : parent
    CART ||--o{ CART_ITEM : contains
    BOOK ||--o{ CART_ITEM : in
    ORDER ||--|{ ORDER_ITEM : contains
    BOOK ||--o{ ORDER_ITEM : "snapshot of"
    ORDER ||--o{ PAYMENT : "paid by"
    BOOK ||--o{ REVIEW : has
    BOOK ||--o{ STOCK_MOVEMENT : audits
    ORDER ||--o{ STOCK_MOVEMENT : causes
```

The full column-level ERD is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#5-data-model-erd).

### Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PAID: payment succeeded (webhook)
    PENDING --> CANCELLED: customer/admin (stock restored)
    PAID --> SHIPPED: admin
    PAID --> CANCELLED: admin (stock restored, refund)
    PAID --> REFUNDED: admin
    SHIPPED --> DELIVERED: admin
    SHIPPED --> REFUNDED: admin
    DELIVERED --> REFUNDED: admin
```

## API overview

Base path `/api/v1` (except `/health`). Errors always look like `{ "error": { "code", "message", "details" } }`. Lists return `{ "data": [...], "meta": { "page", "limit", "total", "totalPages" } }`.
**P** = public, **U** = signed-in user, **A** = admin.

| Area | Endpoints | Access |
|---|---|---|
| Auth | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | P (logout: U) |
| Profile | `GET/PATCH /me`, `GET/POST /me/addresses`, `PATCH/DELETE /me/addresses/:id` | U |
| Catalog | `GET /books` (`q`, `categoryId`, `categorySlug`, `authorId`, `minPrice`, `maxPrice`, `inStock`, `sort`, `order`, `page`, `limit`), `GET /books/:id`, `GET /authors[/:id]`, `GET /categories[/:id]` | P |
| Cart | `GET/DELETE /cart`, `POST /cart/items`, `PATCH/DELETE /cart/items/:bookId` | U |
| Orders | `POST /orders` (checkout), `GET /orders`, `GET /orders/:id`, `POST /orders/:id/cancel` | U |
| Payments | `POST /orders/:id/pay` (`Idempotency-Key` header), `POST /payments/webhook` | U / signed |
| Reviews | `GET /books/:id/reviews` (P), `POST /books/:id/reviews`, `PATCH/DELETE /reviews/:id` | U (A may delete) |
| Admin | `/admin/books`, `/admin/authors`, `/admin/categories`, `/admin/publishers` (POST/PATCH/DELETE), `PATCH /admin/books/:id/stock`, `GET /admin/orders[/:id]`, `POST /admin/orders/:id/transition` | A |
| Ops | `GET /health` | P |

Rules worth knowing: prices are integer cents; totals are always computed server-side from current prices; reviewing requires a `DELIVERED` order containing the book (one review per user per book); deleting catalog items is a soft delete.

## Example: full purchase flow

```bash
API=http://localhost:3000/api/v1

# 1. register (or log in) and capture the access token
TOKEN=$(curl -s $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"me@example.com","password":"a-long-password-123","firstName":"Ada","lastName":"Lovelace"}' | jq -r .accessToken)
AUTH="Authorization: Bearer $TOKEN"

# 2. search, add to cart, add an address
BOOK=$(curl -s "$API/books?q=dune" | jq -r '.data[0].id')
curl -s $API/cart/items -H "$AUTH" -H 'Content-Type: application/json' -d "{\"bookId\":\"$BOOK\",\"quantity\":1}"
ADDR=$(curl -s $API/me/addresses -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"line1":"1 Main St","city":"Springfield","postalCode":"12345","country":"US"}' | jq -r .id)

# 3. checkout, then pay (mock_async: stays PENDING until the webhook confirms)
ORDER=$(curl -s $API/orders -H "$AUTH" -H 'Content-Type: application/json' -d "{\"addressId\":\"$ADDR\"}" | jq -r .id)
PAY=$(curl -s $API/orders/$ORDER/pay -H "$AUTH" -H 'Idempotency-Key: demo-order-1' -H 'Content-Type: application/json' -d '{}')
REF=$(echo "$PAY" | jq -r '.payment.providerRef')   # see the response for the exact shape
```

### Signing the payment webhook

The header is `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, keyed with `PAYMENT_WEBHOOK_SECRET`. Events older than `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` (300) are rejected. Event types: `payment.succeeded`, `payment.failed`.

```bash
SECRET=dev-only-webhook-secret    # the value of PAYMENT_WEBHOOK_SECRET
BODY="{\"type\":\"payment.succeeded\",\"data\":{\"providerRef\":\"$REF\"}}"
T=$(date +%s)
SIG=$(printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -s $API/payments/webhook -H 'Content-Type: application/json' -H "X-Signature: t=$T,v1=$SIG" -d "$BODY"
curl -s $API/orders/$ORDER -H "$AUTH" | jq .status      # "PAID"
```

To skip the webhook while experimenting, pay with `{"paymentMethod":"mock_success"}`; `mock_decline` simulates a declined card.

## Project layout

```
prisma/        schema, migrations (hand-written SQL for tsvector/trigram/CHECK/partial indexes), seed
src/           one folder per module: *.module.ts, *.controller.ts, *.service.ts, dto/, *.spec.ts
test/          integration suites (*.int-spec.ts), helpers, Jest config
docs/          architecture and security notes
```

> **Migrations:** the initial migration is hand-edited (generated `tsvector` column, `pg_trgm` indexes, CHECK constraints, a partial unique index on payments). `prisma migrate diff` will report these as drift. That is expected: apply changes with `prisma migrate deploy`, and do not let `migrate dev` "fix" them.
