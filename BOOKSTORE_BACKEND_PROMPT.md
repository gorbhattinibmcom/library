# Prompt: eCommerce Bookstore Backend (for IBM Bob / agentic tools)

Copy everything below the line into Bob (Agent mode). For best results, run the phases one at a time, or use Plan mode first and then Agent mode.

---

## Role
You are a senior backend engineer. Build the backend for an online bookstore, working in this workspace (`c:\library`). Work in small, verifiable increments. Plan before you code, and run the tests after each phase.

## Goal
Deliver a production-quality REST API for an eCommerce bookstore. It must support catalog browsing, search, user accounts, a shopping cart, checkout and orders, inventory, payments (mocked), and admin management.

## Tech stack (change these if you prefer others)
- Language and framework: Node.js 20 and TypeScript with NestJS (or Express). Python and FastAPI is an acceptable alternative.
- Database: PostgreSQL with migrations (Prisma or TypeORM). Use SQLite only for local tests.
- Auth: JWT access and refresh tokens, bcrypt/argon2 password hashing, role-based access control (`customer`, `admin`).
- API docs: OpenAPI/Swagger generated from code.
- Testing: Jest (unit and integration) and Supertest.
- Tooling: ESLint, Prettier, Docker and docker-compose (app and Postgres), a `.env.example` file, and a GitHub Actions CI workflow.

## Domain requirements
1. **Catalog**: Books (ISBN, title, description, price, currency, cover URL, publication date, language, page count, stock), Authors, Categories/Genres, Publishers. Books can have many authors and many categories.
2. **Search and browse**: Pagination, sorting (price, date, rating), filters (category, author, price range, in-stock), and full-text search on title, author, and ISBN.
3. **Users**: Register, login, refresh token, logout, profile, and multiple addresses.
4. **Cart**: Add, update, and remove items. The cart persists per user, and prices and stock are validated on every change.
5. **Checkout and orders**: Create an order from the cart in a single transaction. The order has statuses (`PENDING`, `PAID`, `SHIPPED`, `DELIVERED`, `CANCELLED`, `REFUNDED`), line items with price snapshots, totals, tax, and shipping. Order history and detail endpoints.
6. **Inventory**: Decrement stock atomically at checkout. Prevent overselling under concurrent requests (use row locks or optimistic locking). Restore stock on cancellation.
7. **Payments**: A payment-provider abstraction with a mock implementation, plus a webhook endpoint that updates order status. Payments must be idempotent (idempotency key).
8. **Reviews and ratings**: Only verified purchasers can review. Keep an average rating per book.
9. **Admin**: CRUD for books, authors, categories, and inventory. Order management, with status transitions validated by a state machine.
10. **Non-functional**: Input validation (DTOs), consistent error format, structured logging, rate limiting, CORS, helmet, health check endpoint (`/health`), and soft deletes for catalog items.

## Deliverables
- Source code with a clean modular structure (`auth`, `users`, `books`, `authors`, `categories`, `cart`, `orders`, `payments`, `inventory`, `reviews`, `admin`).
- Database schema and migrations, plus a seed script with at least 50 realistic books.
- OpenAPI spec reachable at `/api/docs`.
- Unit tests for business logic (cart, pricing, order state machine, inventory) and integration tests for the main flows. Target at least 80% coverage on services.
- `README.md` with setup, run, test, and API overview. Also add an architecture diagram (Mermaid) and an ERD.
- Dockerfile, docker-compose.yml, `.env.example`, and a CI workflow.

## Working process (follow in order)
1. **Plan**: Read the workspace, then propose the architecture, folder structure, ERD, and API endpoint list. Write them to `docs/ARCHITECTURE.md`. Stop and wait for my approval before coding.
2. **Scaffold**: Project setup, linting, Docker, config, and health endpoint.
3. **Data layer**: Schema, migrations, and seed data.
4. **Auth and users**.
5. **Catalog and search**.
6. **Cart**.
7. **Orders, inventory, and payments**, including concurrency tests.
8. **Reviews and admin**.
9. **Hardening**: Security review (OWASP API Top 10), rate limiting, and logging.
10. **Docs and CI**.

After each phase: run lint, type-check, and tests, fix any failures, and summarize what you did and what comes next. Use a todo list to track progress.

## Constraints and quality bar
- Make the smallest change that satisfies each requirement. Don't add features I didn't ask for.
- No secrets in code. Read configuration from environment variables.
- Never trust client input. Validate everything and use parameterized queries.
- Use database transactions for multi-step writes (checkout, cancellation).
- Return consistent JSON errors: `{ "error": { "code", "message", "details" } }`.
- Use meaningful commit-sized steps and clear naming. Add comments only where intent isn't obvious.
- If a requirement is ambiguous, state your assumption briefly and continue. Ask only when it blocks progress.

## Definition of done
- `docker-compose up` starts the API and database.
- Migrations and seed run cleanly.
- All tests pass in CI, and lint and type-check are clean.
- The full flow works end to end: register, login, search, add to cart, checkout, pay (mock webhook), and view the order.
- Two concurrent checkouts of the last copy of a book result in exactly one success.
