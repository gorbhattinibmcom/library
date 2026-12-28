# Bookstore Backend – Architecture Plan

Status: **Implemented.** This document was the approved plan. The implementation differs in these places:
- SQLite was dropped. Integration tests use Postgres (open question 1 approved).
- Soft deletes are explicit `deletedAt: null` filters in the services, not a Prisma extension.
- `PATCH /admin/books/:id/stock` takes `{ delta }` only; the movement reason is always `ADMIN_ADJUST`.
- Integration tests live flat in `test/*.int-spec.ts`, and the coverage threshold (80%) is enforced on the integration run, because most services are exercised through the real database.
- Reviewer names are exposed as first name only on `GET /books/:id/reviews`.

## 1. Stack decisions

| Concern | Choice | Notes |
|---|---|---|
| Runtime / framework | Node.js 20, TypeScript (strict), NestJS 10 | Express adapter |
| DB / ORM | PostgreSQL 16, Prisma | Migrations via `prisma migrate`; raw SQL migration for FTS/trigram indexes |
| Auth | `@nestjs/jwt`, `passport-jwt`, argon2 | Access (15 min) + rotating refresh tokens (7 d), RBAC guard |
| Validation | `class-validator` / `class-transformer` | Global `ValidationPipe` (whitelist, forbidNonWhitelisted) |
| API docs | `@nestjs/swagger` | Served at `/api/docs` |
| Security / ops | `helmet`, CORS allow-list, `@nestjs/throttler`, `nestjs-pino`, `@nestjs/terminus` | `/health` |
| Tests | Jest, Supertest | Unit (mocked) + integration (real Postgres) |
| Tooling | ESLint, Prettier, Docker, docker-compose, GitHub Actions | `.env.example` |

### Deviation from the prompt (needs your OK)
The prompt allows SQLite for local tests. **I propose not using SQLite.** It has no `SELECT … FOR UPDATE` or row-level locking, no `tsvector` or trigram search, and no true concurrency. Those are exactly the behaviours we must test (oversell prevention, search). Integration tests will run against a throwaway Postgres container (docker-compose `db-test` service locally, a service container in CI). Unit tests need no database.

## 2. Assumptions
- Money is stored as **integer minor units** (cents) plus an ISO currency code. Single store currency (default `USD`); the per-book `currency` field is stored, but a cart or order must use one currency.
- Tax is a flat configurable rate (`TAX_RATE`, default 8%). Shipping is a flat fee (`SHIPPING_FLAT_CENTS`) with free shipping above `FREE_SHIPPING_THRESHOLD_CENTS`. Both are computed server-side and snapshotted on the order.
- Physical books only; no digital delivery, discounts, or coupons.
- Payment is **mocked** behind a `PaymentProvider` interface. The webhook is authenticated with an HMAC signature (`PAYMENT_WEBHOOK_SECRET`).
- Checkout creates a `PENDING` order and reserves stock immediately. Payment moves the order to `PAID`. Unpaid orders can be cancelled by the user, which restores stock. Auto-expiry of unpaid orders is out of scope (documented as a future item).
- Reviews: one per user per book, only if the user has a `DELIVERED` order containing that book. (`PAID`/`SHIPPED` is not enough, which is my reading of "verified purchaser". Tell me if you want `PAID`.)
- Soft delete (`deletedAt`) applies to books, authors, categories, and publishers. Users and orders are never hard-deleted.
- Registration is open and always creates `customer`. Admins come from the seed script or a CLI/env bootstrap, never from the API.

## 3. High-level architecture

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
        Orders --> Pay
        Auth & Users & Books & Cart & Orders & Inv & Pay & Rev & Admin --> Prisma
    end

    Pay -->|PaymentProvider interface| Mock[MockPaymentProvider]
    Mock -.signed webhook.-> Pay
    Prisma --> PG[(PostgreSQL)]
```

### Module responsibilities and dependencies
- `auth`: register, login, refresh (rotation + reuse detection), logout, JWT strategy, `RolesGuard`, `@Roles()`, `@CurrentUser()`.
- `users`: profile (`/me`), addresses CRUD.
- `books`: catalog read/search (public) and write (admin). `authors`, `categories`, and publishers follow the same pattern.
- `cart`: per-user cart. Every mutation re-validates price and stock.
- `inventory`: the **only** code that changes `Book.stock`. It exposes `reserve(tx, items)`, `release(tx, items)`, and `adjust(tx, bookId, delta, reason)`.
- `orders`: checkout, history, detail, cancel, and the **order state machine** (pure function, fully unit-tested).
- `payments`: `PaymentProvider` abstraction, mock provider, idempotent pay endpoint, signed webhook.
- `reviews`: create, update, delete, list. Maintains `Book.ratingAvg` and `ratingCount`.
- `admin`: admin-only controllers (`/admin/...`) for catalog, inventory, and orders. They are thin and delegate to the domain services above, so there is no duplicated logic.
- `common`: exception filter, pagination DTO, money helpers, config validation, Prisma service and soft-delete extension.

## 4. Folder structure

```
c:\library
├─ docs/
│  └─ ARCHITECTURE.md
├─ prisma/
│  ├─ schema.prisma
│  ├─ migrations/            # includes raw SQL for tsvector / pg_trgm / CHECK constraints
│  └─ seed.ts                # 1 admin, 1 customer, ≥50 books, authors, categories
├─ src/
│  ├─ main.ts
│  ├─ app.module.ts
│  ├─ config/                # typed config + env validation
│  ├─ common/
│  │  ├─ filters/            # AllExceptionsFilter → {error:{code,message,details}}
│  │  ├─ dto/                # PaginationQueryDto, PageDto
│  │  ├─ money/              # cents helpers, tax/shipping calc
│  │  └─ prisma/             # PrismaModule/Service, soft-delete extension
│  ├─ auth/    users/    books/    authors/    categories/
│  ├─ cart/    orders/   inventory/    payments/    reviews/    admin/
│  └─ health/
├─ test/
│  ├─ integration/           # *.int-spec.ts (real Postgres)
│  ├─ jest-int.config.ts
│  └─ helpers/               # app bootstrap, db reset, factories
├─ .github/workflows/ci.yml
├─ Dockerfile
├─ docker-compose.yml        # api, db, db-test (profile: test)
├─ .env.example
├─ .eslintrc.cjs  .prettierrc  tsconfig*.json  package.json
└─ README.md
```

Each domain module contains `*.module.ts`, `*.controller.ts`, `*.service.ts`, `dto/`, and `*.spec.ts`.

## 5. Data model (ERD)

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
    CATEGORY ||--o{ CATEGORY : "parent"

    CART ||--o{ CART_ITEM : contains
    BOOK ||--o{ CART_ITEM : "in"

    ORDER ||--|{ ORDER_ITEM : contains
    BOOK ||--o{ ORDER_ITEM : "snapshot of"
    ORDER ||--o{ PAYMENT : "paid by"
    BOOK ||--o{ REVIEW : "reviewed in"
    BOOK ||--o{ STOCK_MOVEMENT : audits
    ORDER ||--o{ STOCK_MOVEMENT : causes

    USER {
        uuid id PK
        string email UK
        string passwordHash
        enum role "CUSTOMER|ADMIN"
        string firstName
        string lastName
        datetime createdAt
    }
    ADDRESS {
        uuid id PK
        uuid userId FK
        string line1
        string line2
        string city
        string region
        string postalCode
        string country
        bool isDefault
    }
    REFRESH_TOKEN {
        uuid id PK
        uuid userId FK
        string tokenHash UK
        uuid familyId
        datetime expiresAt
        datetime revokedAt
    }
    PUBLISHER {
        uuid id PK
        string name UK
        datetime deletedAt
    }
    AUTHOR {
        uuid id PK
        string name
        string bio
        datetime deletedAt
    }
    CATEGORY {
        uuid id PK
        string name UK
        string slug UK
        uuid parentId FK
        datetime deletedAt
    }
    BOOK {
        uuid id PK
        string isbn UK
        string title
        text description
        int priceCents "CHECK >= 0"
        string currency
        string coverUrl
        date publishedAt
        string language
        int pageCount
        int stock "CHECK >= 0"
        decimal ratingAvg
        int ratingCount
        uuid publisherId FK
        tsvector searchVector
        datetime deletedAt
    }
    BOOK_AUTHOR {
        uuid bookId PK
        uuid authorId PK
        int position
    }
    BOOK_CATEGORY {
        uuid bookId PK
        uuid categoryId PK
    }
    CART {
        uuid id PK
        uuid userId UK
        datetime updatedAt
    }
    CART_ITEM {
        uuid id PK
        uuid cartId FK
        uuid bookId FK
        int quantity "CHECK > 0"
    }
    ORDER {
        uuid id PK
        string orderNumber UK
        uuid userId FK
        enum status
        string currency
        int subtotalCents
        int taxCents
        int shippingCents
        int totalCents
        json shippingAddress "snapshot"
        int version "optimistic lock"
        datetime createdAt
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
        string provider
        string providerRef
        string idempotencyKey UK
        enum status "PENDING|SUCCEEDED|FAILED|REFUNDED"
        int amountCents
        datetime createdAt
    }
    REVIEW {
        uuid id PK
        uuid userId FK
        uuid bookId FK
        int rating "CHECK 1..5"
        string title
        text body
        datetime createdAt
    }
    STOCK_MOVEMENT {
        uuid id PK
        uuid bookId FK
        uuid orderId FK
        int delta
        enum reason "CHECKOUT|CANCEL|ADMIN_ADJUST|SEED"
        datetime createdAt
    }
```

Constraints and indexes (some in raw SQL migration):
- `Book.stock >= 0`, `CartItem.quantity > 0`, and `Review.rating BETWEEN 1 AND 5` are CHECK constraints. Unique `(userId, bookId)` on Review, unique `(cartId, bookId)` on CartItem.
- `Book.searchVector` is a generated `tsvector` (title weight A, description weight C) with a GIN index. `pg_trgm` GIN indexes on `Book.title` and `Author.name` support partial matching and typo tolerance. ISBN matches exactly after stripping hyphens.
- Btree indexes on `Book(priceCents)`, `Book(publishedAt)`, `Book(ratingAvg)`, `Order(userId, createdAt)`, and the foreign keys. Soft-delete queries filter on `deletedAt IS NULL`.

## 6. Key design decisions

### 6.1 Oversell prevention (inventory)
Inside the checkout transaction, for each item (sorted by `bookId` to avoid deadlocks):
```sql
UPDATE "Book" SET stock = stock - $qty
WHERE id = $id AND "deletedAt" IS NULL AND stock >= $qty;
```
If the affected row count is 0, the transaction aborts with `409 INSUFFICIENT_STOCK`. The conditional update takes a row lock, so concurrent checkouts serialize on the row. The `CHECK (stock >= 0)` constraint is a backstop. Every change writes a `StockMovement` row for audit. Cancellation does the inverse (`stock + qty`) and is guarded by the order state machine, so it can't be applied twice.

### 6.2 Checkout transaction (`POST /orders`)
1. Begin an interactive Prisma transaction (`ReadCommitted`).
2. Load the cart and its books. Reject an empty cart or a mixed currency.
3. Re-price from current book prices (never from client data), then compute subtotal, tax, shipping, and total.
4. `inventory.reserve(tx, items)`.
5. Create the `Order` (`PENDING`) with `OrderItem` price and title snapshots, plus the shipping address snapshot copied from the chosen `addressId`.
6. Clear the cart. Commit.

### 6.3 Order state machine
```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PAID: payment succeeded
    PENDING --> CANCELLED: user/admin cancel (stock restored)
    PAID --> SHIPPED: admin
    PAID --> CANCELLED: admin (stock restored, refund)
    PAID --> REFUNDED: admin/refund
    SHIPPED --> DELIVERED: admin
    SHIPPED --> REFUNDED: admin
    DELIVERED --> REFUNDED: admin
    CANCELLED --> [*]
    REFUNDED --> [*]
```
A pure function `canTransition(from, to, actorRole)` plus an `applyTransition` service method. Updates use `updateMany({ where: { id, status: from, version } })` for optimistic locking, so racing transitions fail with `409`. Side effects: `→CANCELLED` releases stock. `PAID→CANCELLED` also marks the payment `REFUNDED` (mock).

### 6.4 Payments and idempotency
- `PaymentProvider` interface: `charge({ orderId, amountCents, currency, idempotencyKey })` and `refund(providerRef)`. `MockPaymentProvider` returns a deterministic result. For example, a magic test token fails the charge, and a charge can be set to resolve asynchronously via a webhook.
- `POST /orders/:id/pay` requires an `Idempotency-Key` header. `Payment.idempotencyKey` is unique. A repeated key returns the stored result without charging again. A key reused with a different order or amount returns `422`.
- `POST /payments/webhook` is public but verified with an HMAC-SHA256 signature header and a timestamp tolerance. It is idempotent: it ignores events for an order already in the target state. On `payment.succeeded` it moves the order `PENDING→PAID`. On `payment.failed` it records the failure and leaves the order `PENDING`.

### 6.5 Auth
- Passwords are hashed with argon2id. Access JWT is 15 min with `sub` and `role`. Refresh token is an opaque random value stored **hashed**, rotated on each use, and grouped by `familyId`. Reuse of a revoked token revokes the whole family. Logout revokes the current token (or the family).
- `JwtAuthGuard` is applied globally, and `@Public()` opts routes out. `RolesGuard` with `@Roles('ADMIN')` protects `/admin/*`.
- Strict throttling on `/auth/*` (e.g. 10 requests/min per IP), default throttling elsewhere.

### 6.6 Search and listing (`GET /books`)
Query params: `q`, `categoryId` or `categorySlug`, `authorId`, `minPrice`, `maxPrice`, `inStock`, `sort` (`price|publishedAt|rating`), `order` (`asc|desc`), `page`, `limit` (max 100).
- With `q`: use raw parameterized SQL combining `websearch_to_tsquery` on `searchVector`, trigram similarity on title and author name, and exact ISBN match. Results are ranked by relevance when no explicit `sort` is given.
- Without `q`: Prisma query builder. The response is `{ data, meta: { page, limit, total, totalPages } }`.

### 6.7 Ratings
`Book.ratingAvg` and `ratingCount` are denormalized and recomputed in the same transaction as every review create, update, or delete. This makes sorting by rating cheap.

### 6.8 Errors and logging
The global filter maps `HttpException`, validation errors, and Prisma errors (`P2002`→409, `P2025`→404) to `{ "error": { "code", "message", "details" } }`. Stable `code` values are for example `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `INSUFFICIENT_STOCK`, `INVALID_STATE_TRANSITION`, `RATE_LIMITED`. Pino logs JSON with a request id, and redacts `authorization`, `password`, and token fields.

## 7. API endpoint list

Base path `/api/v1` (docs at `/api/docs`). **P** = public, **U** = authenticated user, **A** = admin.

### Auth
| Method | Path | Access |
|---|---|---|
| POST | `/auth/register` | P |
| POST | `/auth/login` | P |
| POST | `/auth/refresh` | P |
| POST | `/auth/logout` | U |

### Users
| Method | Path | Access |
|---|---|---|
| GET / PATCH | `/me` | U |
| GET / POST | `/me/addresses` | U |
| PATCH / DELETE | `/me/addresses/:id` | U |

### Catalog
| Method | Path | Access |
|---|---|---|
| GET | `/books` (search/filter/sort/paginate) | P |
| GET | `/books/:id` | P |
| GET | `/books/:id/reviews` | P |
| GET | `/authors`, `/authors/:id` | P |
| GET | `/categories`, `/categories/:id` | P |

### Cart
| Method | Path | Access |
|---|---|---|
| GET | `/cart` | U |
| POST | `/cart/items` `{bookId, quantity}` | U |
| PATCH | `/cart/items/:bookId` `{quantity}` | U |
| DELETE | `/cart/items/:bookId` | U |
| DELETE | `/cart` | U |

### Orders and payments
| Method | Path | Access |
|---|---|---|
| POST | `/orders` `{addressId}` (checkout) | U |
| GET | `/orders` | U |
| GET | `/orders/:id` | U (owner) |
| POST | `/orders/:id/cancel` | U (owner, `PENDING` only) |
| POST | `/orders/:id/pay` (`Idempotency-Key` header) | U (owner) |
| POST | `/payments/webhook` (HMAC) | P (signed) |

### Reviews
| Method | Path | Access |
|---|---|---|
| POST | `/books/:id/reviews` | U (verified purchaser) |
| PATCH / DELETE | `/reviews/:id` | U (owner) / A |

### Admin
| Method | Path |
|---|---|
| POST / PATCH / DELETE | `/admin/books`, `/admin/books/:id` |
| POST / PATCH / DELETE | `/admin/authors`, `/admin/authors/:id` |
| POST / PATCH / DELETE | `/admin/categories`, `/admin/categories/:id` |
| POST / PATCH / DELETE | `/admin/publishers`, `/admin/publishers/:id` |
| PATCH | `/admin/books/:id/stock` `{delta, reason}` |
| GET | `/admin/orders` (filter by status, user, date) |
| GET | `/admin/orders/:id` |
| POST | `/admin/orders/:id/transition` `{to}` |

### Ops
| Method | Path | Access |
|---|---|---|
| GET | `/health` (outside the `/api/v1` prefix, as the prompt specifies) | P |

## 8. Test strategy
- **Unit** (no DB, mocked Prisma): money and tax/shipping calculation, cart rules, order state machine (full transition matrix), inventory reserve/release logic, payment idempotency, auth token rotation and reuse detection, and rating recalculation. Target at least 80% coverage on `*.service.ts`, enforced via Jest `coverageThreshold`.
- **Integration** (Supertest and real Postgres, DB reset between suites): main user flow (register → login → search → cart → checkout → pay via webhook → view order), RBAC checks, validation and error format, search and filters, cancel restores stock, and **concurrency**: N parallel checkouts for a book with stock 1 give exactly 1 success and N−1 `409`, and final stock is 0.

## 9. Delivery phases and exit criteria

| # | Phase | Exit criteria |
|---|---|---|
| 1 | Plan | This document approved |
| 2 | Scaffold | App boots, `/health` OK, lint, type-check, and test pass, `docker-compose up` starts API and DB |
| 3 | Data layer | Migrations apply cleanly, seed loads ≥50 books and 2 users |
| 4 | Auth and users | Auth and RBAC tests pass |
| 5 | Catalog and search | Search, filter, sort, and paginate tests pass |
| 6 | Cart | Cart tests pass, including price and stock validation |
| 7 | Orders, inventory, payments | State machine, idempotency, and concurrency tests pass |
| 8 | Reviews and admin | Verified-purchaser and admin access tests pass |
| 9 | Hardening | OWASP API Top 10 checklist reviewed, throttling and log redaction verified |
| 10 | Docs and CI | README, diagrams, CI green, and the Definition of Done verified end to end |

## 10. Out of scope (not building unless asked)
Real payment gateway, email notifications, password reset, coupons and discounts, multi-currency conversion, order expiry job, wishlists, image upload, and a frontend.

## 11. Open questions for approval
1. OK to drop SQLite and use Postgres for integration tests (section 1)?
2. OK with **NestJS + Prisma** as the stack?
3. Verified purchaser = has a `DELIVERED` order with the book (section 2). Should `PAID` also count?
4. Is flat-rate tax and shipping (configurable via env) acceptable?
