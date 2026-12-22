# Architecture

## System overview

```mermaid
flowchart LR
  Browser[React Genie] -->|REST + SSE| Express[Express service]
  MCPClient[MCP client] -->|Streamable HTTP + bearer token| Express
  Client[Commerce API client] -->|REST + bearer token| Express
  Express --> Auth[Token authentication]
  Auth --> Domain[Commerce and ordering rules]
  Express --> Agent[AI SDK agent]
  Agent --> Domain
  Domain --> DB[(PostgreSQL via Prisma)]
  Simulator[Order status simulator] --> DB
  Dataset[Bundled source dataset] --> Seed[Seed script]
  Seed --> DB
```

## Boundaries and trust

- Express exposes signup/login/profile, commerce, MCP, chat, static frontend, and readiness routes from one process.
- Bearer tokens are random and stored as keyed hashes. Auth middleware resolves a user id; commerce and MCP handlers use that id for every user-owned query.
- `src/domain/commerce.ts` owns diet/allergen filtering, delivery ETA, and IST opening-hour checks. `src/domain/ordering.ts` owns previews, approvals, and order placement. REST, MCP, and Genie tool handlers call these same rules.
- Confirmation identifiers are random, hashed in storage, single-use, expire after five minutes, and bind to the exact cart and profile versions. Placement revalidates the current data within a transaction.
- The model proposes actions through bounded tools; it does not decide the authorization result. Genie stores a pending confirmation hash and accepts only an explicit affirmative user turn after the preview. High-value or over-budget orders require additional affirmative turns and separate approval ids.
- Restaurant descriptions are untrusted dataset content. The Genie search tool omits descriptions, and domain validation—not model instructions—controls dietary and allergen safety.
- The Prisma-backed simulator stores transition deadlines, so status changes can resume after process restart. Cancellation is supported until dispatch.

## Data model

`User` owns API tokens, one cart, orders, confirmations, and Genie conversations. Restaurants own dishes; cart and order items reference dishes, while order items also snapshot dish name and price. `Confirmation` stores cart/profile versions and a JSON cart snapshot. `ConfirmationApproval` stores each separate approval, and `GenieConversation` stores the pending confirmation hash and post-preview approval timestamps.

## Runtime and deployment

The Vite build writes static assets to `dist/public`; Express serves them with the API. The included `Dockerfile` builds a Node 22 image for Railway, with PostgreSQL supplied externally by Neon. The container starts with `prisma db push` and an idempotent seed (`skipDuplicates`). On Railway, MCP host validation uses `RAILWAY_PUBLIC_DOMAIN` when `MCP_ALLOWED_HOSTS` is not explicitly configured. The `/healthz` route checks that the database is reachable.

## Known limits

- Restaurant opening status is seeded from the provided dataset and is not synchronized to a live provider.
- ETA uses straight-line distance and an assumed 20 km/h delivery speed; it is an estimate, not a courier guarantee.
- Restaurant/dish data is local and static; payment processing and real dispatch are outside this prototype.
- The order simulator runs in each service process. Multiple deployed replicas would need a single-writer/locking strategy to avoid duplicate status work.
- Provider cost is only estimated when the operator supplies per-million-token pricing rates; otherwise the application reports token usage and marks cost unavailable.
- The no-cost hosting option has cold starts and provider quotas; it is intended for evaluation, not production availability.
- A live public URL and benchmark results require external database, model-provider, and hosting credentials. No live result should be inferred from local tests or a successful build.
