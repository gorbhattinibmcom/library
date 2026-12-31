# Bookstore Backend

REST API for an online bookstore: catalog and search, accounts, cart, checkout and orders, inventory, mocked payments, reviews, and admin management.

Stack: Node.js 20, TypeScript (strict), NestJS 10, PostgreSQL 16, Prisma, JWT + argon2, Jest + Supertest. The design rationale is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Quick start (Docker)

```bash
cp .env.example .env          # then replace every "change-me" secret
docker compose up --build     # starts Postgres and the API
```

On start, the API container applies migrations (`prisma migrate deploy`). To load the sample catalog (56 books, categories, authors, publishers) and an admin user, set `SEED_ON_START=true` in `.env`, or run the seed once against the running stack:

```bash
docker compose exec -e SEED_ADMIN_PASSWORD='choose-a-password' api node dist/prisma/seed.js
```

The seed is idempotent. The admin email defaults to `admin@bookstore.local` (override with `SEED_ADMIN_EMAIL`). If `SEED_ADMIN_PASSWORD` is not set, a random password is generated and printed once.

- API: <http://localhost:3000/api/v1>
- Swagger UI / OpenAPI: <http://localhost:3000/api/docs>
- Health check: <http://localhost:3000/health>

## Local development (without Docker for the API)

Requires Node.js 20+ and a Postgres 16 database.

```bash
cp .env.example .env          # set DATABASE_URL to your database
npm ci
npx prisma migrate deploy     # apply migrations
npm run seed                  # optional sample data
npm run start:dev
```

### Configuration

All configuration comes from environment variables, validated at boot (the app refuses to start on invalid values). See [`.env.example`](.env.example) for the full list: database, JWT secrets and TTLs, CORS allow-list, rate limits, tax and shipping, and the payment webhook secret. Secrets must be at least 32 characters.

## Testing and quality checks

| Command | What it does |
|---|---|
| `npm run lint` | ESLint |
| `npm run format:check` | Prettier check |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Compile to `dist/` |
| `npm test` / `npm run test:cov` | Unit tests (no database), with a coverage threshold of 80% on services |
| `npm run test:int` | Integration tests (Supertest against a real Postgres) |

Integration tests need a **disposable** Postgres database, because they apply migrations and write data. Point `DATABASE_URL` at it:

```bash
docker run -d --name bookstore-test-db -p 5433:5432 \
  -e POSTGRES_USER=bookstore -e POSTGRES_PASSWORD=bookstore -e POSTGRES_DB=bookstore_test postgres:16-alpine

# PowerShell: $env:DATABASE_URL = "postgresql://bookstore:bookstore@localhost:5433/bookstore_test?schema=public"
export DATABASE_URL="postgresql://bookstore:bookstore@localhost:5433/bookstore_test?schema=public"
npm run test:int
```

The integration suites cover the full customer flow (register, login, search, cart, checkout, pay, webhook, view order), RBAC, validation, rate limiting, and concurrency: two parallel checkouts of the last copy of a book produce exactly one success and one `409`.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs lint, format check, type-check, build and unit tests; the integration tests against a Postgres service container; and a Docker image build.

## Architecture

```mermaid
flowchart LR
    Client[Web / Mobile client] -->|HTTPS JSON| API

    subgraph API[NestJS API]
        direction TB
        MW[Helmet · CORS · Throttler · Pino · ValidationPipe · ExceptionFilter]
        Auth[auth]
        Users[users]
        Books[books / authors / categories]
        Cart[cart]
        Orders[orders]
        Inv[inventory]
        Pay[payments]
        Rev[reviews]
        Admin[admin]
        Prisma[(PrismaService)]
        MW --> Auth & Users & Books & Cart & Orders & Pay & Rev & Admin
        Orders --> Inv
        Orders --> Cart
        Auth & Users & Books & Cart & Orders & Inv & Pay & Rev & Admin --> Prisma
    end

    Pay -->|PaymentProvider interface| Mock[MockPaymentProvider]
    Mock -.signed webhook.-> Pay
    Prisma --> PG[(PostgreSQL)]
```

Key points:

- **Money** is stored as integer cents plus a currency code. Tax (`TAX_RATE`) and flat shipping (`SHIPPING_FLAT_CENTS`, free over `FREE_SHIPPING_OVER_CENTS`) are computed server-side and snapshotted on the order.
- **Inventory** is the only code that changes `Book.stock`. Checkout reserves stock with a conditional `UPDATE ... WHERE stock >= qty` inside one transaction, so concurrent checkouts cannot oversell. Cancelling an order restores stock.
- **Order state machine**: `PENDING → PAID → SHIPPED → DELIVERED`, with `CANCELLED` and `REFUNDED` branches. Invalid transitions return `409 INVALID_STATE_TRANSITION`.
- **Payments** sit behind a `PaymentProvider` interface with a mock implementation. `POST /orders/:id/pay` requires an `Idempotency-Key` header; the provider calls back through `POST /payments/webhook`, authenticated by an HMAC-SHA256 signature (`X-Webhook-Signature: sha256=<hex>` over the raw body, secret `PAYMENT_WEBHOOK_SECRET`). Webhook events are deduplicated by `eventId`.
- **Auth**: short-lived access JWT plus rotating refresh tokens stored hashed; roles `CUSTOMER` and `ADMIN`. Registration always creates a customer; admins come from the seed script.
- **Errors** always look like `{ "error": { "code", "message", "details" } }`. Logs are structured JSON (pino) with credentials redacted.
- **Reviews** require a verified purchase and maintain `Book.ratingAvg` / `ratingCount`.
- Catalog entities (books, authors, categories) use soft deletes.

## Data model

```mermaid
erDiagram
    USER ||--o{ ADDRESS : has
    USER ||--o{ REFRESH_TOKEN : owns
    USER ||--o| CART : has
    USER ||--o{ ORDER : places
    USER ||--o{ REVIEW : writes

    PUBLISHER ||--o{ BOOK : publishes
    BOOK ||--o{ BOOK_AUTHOR : ""
    AUTHOR ||--o{ BOOK_AUTHOR : ""
    BOOK ||--o{ BOOK_CATEGORY : ""
    CATEGORY ||--o{ BOOK_CATEGORY : ""
    CATEGORY ||--o{ CATEGORY : parent

    CART ||--o{ CART_ITEM : contains
    BOOK ||--o{ CART_ITEM : "in"

    ORDER ||--|{ ORDER_ITEM : contains
    BOOK ||--o{ ORDER_ITEM : "snapshot of"
    ORDER ||--o{ PAYMENT : "paid by"
    BOOK ||--o{ REVIEW : "reviewed in"
    BOOK ||--o{ STOCK_MOVEMENT : audits

    USER {
        uuid id PK
        string email UK
        string passwordHash
        enum role "CUSTOMER|ADMIN"
        string name
    }
    ADDRESS {
        uuid id PK
        uuid userId FK
        string recipient
        string line1
        string city
        string postalCode
        string country
        bool isDefault
    }
    REFRESH_TOKEN {
        uuid id PK
        uuid userId FK
        string tokenHash UK
        datetime expiresAt
        datetime revokedAt
    }
    PUBLISHER {
        uuid id PK
        string name UK
    }
    AUTHOR {
        uuid id PK
        string name
        datetime deletedAt
    }
    CATEGORY {
        uuid id PK
        string name
        string slug UK
        uuid parentId FK
        datetime deletedAt
    }
    BOOK {
        uuid id PK
        string isbn UK
        string title
        int priceCents
        string currency
        date publishedAt
        int stock
        decimal ratingAvg
        int ratingCount
        uuid publisherId FK
        datetime deletedAt
    }
    CART {
        uuid id PK
        uuid userId UK
    }
    CART_ITEM {
        uuid id PK
        uuid cartId FK
        uuid bookId FK
        int quantity
    }
    ORDER {
        uuid id PK
        uuid userId FK
        enum status
        int subtotalCents
        int taxCents
        int shippingCents
        int totalCents
        json shippingAddress "snapshot"
    }
    ORDER_ITEM {
        uuid id PK
        uuid orderId FK
        uuid bookId FK
        string titleSnapshot
        string isbnSnapshot
        int unitPriceCents
        int quantity
    }
    PAYMENT {
        uuid id PK
        uuid orderId FK
        string idempotencyKey UK
        string providerRef UK
        enum status "PENDING|SUCCEEDED|FAILED|REFUNDED"
        int amountCents
    }
    REVIEW {
        uuid id PK
        uuid userId FK
        uuid bookId FK
        int rating
        string comment
    }
    STOCK_MOVEMENT {
        uuid id PK
        uuid bookId FK
        uuid orderId
        int delta
        enum reason "CHECKOUT|CANCEL|ADMIN_ADJUST"
    }
```

A `ProcessedWebhookEvent` table (not shown) records handled webhook event ids. The authoritative schema is [`prisma/schema.prisma`](prisma/schema.prisma), and the migrations also add CHECK constraints and the search indexes.

## API overview

Base path `/api/v1`; `/health` is outside the prefix. Full request and response schemas are in Swagger at `/api/docs`. Access: **P** public, **U** authenticated user, **A** admin. Authenticate with `Authorization: Bearer <accessToken>`.

| Area | Endpoints | Access |
|---|---|---|
| Auth | `POST /auth/register`, `/auth/login`, `/auth/refresh` | P |
| | `POST /auth/logout` | U |
| Profile | `GET`, `PATCH /users/me` | U |
| Addresses | `GET`, `POST /users/me/addresses`; `PATCH`, `DELETE /users/me/addresses/:id` | U |
| Catalog | `GET /books`, `/books/:id`, `/authors`, `/authors/:id`, `/categories`, `/categories/:id` | P |
| Reviews | `GET /books/:bookId/reviews` | P |
| | `POST /books/:bookId/reviews` (verified purchasers); `PATCH`, `DELETE /reviews/:id` | U |
| Cart | `GET`, `DELETE /cart`; `POST /cart/items`; `PATCH`, `DELETE /cart/items/:bookId` | U |
| Orders | `POST /orders` (checkout, body `{ addressId }`), `GET /orders`, `GET /orders/:id`, `POST /orders/:id/cancel` | U |
| Payments | `POST /orders/:id/pay` (`Idempotency-Key` header) | U |
| | `POST /payments/webhook` (HMAC signature) | P (signed) |
| Admin catalog | `POST`, `PATCH`, `DELETE /admin/books`, `/admin/authors`, `/admin/categories` (`/:id` for update and delete) | A |
| Admin inventory | `GET /admin/inventory`, `PATCH /admin/inventory/:bookId` (`{ delta }` or `{ set }`) | A |
| Admin orders | `GET /admin/orders`, `GET /admin/orders/:id`, `PATCH /admin/orders/:id/status` | A |
| Ops | `GET /health` | P |

`GET /books` query parameters: `q` (full-text on title, author, ISBN), `categoryId`, `authorId`, `minPrice`, `maxPrice` (cents), `inStock`, `sort` (`price`, `publishedAt`, `rating`), `order` (`asc`, `desc`), `page`, `limit` (max 100). Lists return `{ items, meta: { page, limit, total, totalPages } }`.

### Example: the customer flow

```bash
API=http://localhost:3000/api/v1

curl -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"me@example.com","password":"Sup3r-secret-pw","name":"Me"}'
TOKEN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"me@example.com","password":"Sup3r-secret-pw"}' | jq -r .accessToken)

curl "$API/books?q=dune&inStock=true"                        # search, copy a book id
ADDR=$(curl -s -X POST $API/users/me/addresses -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"recipient":"Me","line1":"1 Road","city":"Town","postalCode":"99999","country":"US"}' | jq -r .id)
curl -X POST $API/cart/items -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"bookId":"<book id>","quantity":1}'
ORDER=$(curl -s -X POST $API/orders -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"addressId\":\"$ADDR\"}" | jq -r .id)
REF=$(curl -s -X POST $API/orders/$ORDER/pay -H "Authorization: Bearer $TOKEN" \
  -H 'Idempotency-Key: my-unique-key-0001' | jq -r .providerRef)

# Simulate the provider callback (sign the raw body with PAYMENT_WEBHOOK_SECRET)
BODY="{\"eventId\":\"evt-0001\",\"type\":\"payment.succeeded\",\"providerRef\":\"$REF\"}"
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | awk '{print $NF}')"
curl -X POST $API/payments/webhook -H 'Content-Type: application/json' -H "X-Webhook-Signature: $SIG" -d "$BODY"

curl $API/orders/$ORDER -H "Authorization: Bearer $TOKEN"    # status is now PAID
```

## Out of scope

A real payment gateway, email notifications, password reset, coupons and discounts, multi-currency conversion, an unpaid-order expiry job, wishlists, image upload, and a frontend.
