# Twiggy Genie

Twiggy Genie is a safe food-ordering assistant backed by Twiggy's restaurant and menu dataset.

[GitHub repository](https://github.com/Deep7pute55885588/Twiggy)

## Architecture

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

See [ARCHITECTURE.md](./ARCHITECTURE.md) for trust boundaries, data model details, runtime/deployment, and known limits.

## Requirements

- Node.js 22.18 or newer
- PostgreSQL

## Setup

1. Copy `.env.example` to `.env` and set `DATABASE_URL` and `TOKEN_HASH_SECRET`.
2. Install dependencies with `npm install`.
3. Download the dataset with `npm run data:download`.
4. Generate Prisma Client with `npm run db:generate`.
5. Apply the schema with `npm run db:push`.
6. Seed restaurants and dishes with `npm run db:seed`.
7. Start the development server with `npm run dev`.

The dataset is intentionally kept under the ignored `data/` directory. Its README defines the source fields; the Prisma models use those exact restaurant and dish identifiers and preserve the Jain, egg, allergen, spice, and timing attributes.

For chat, configure the selected provider key (`GOOGLE_GENERATIVE_AI_API_KEY` or `GROQ_API_KEY`) and `AI_PROVIDER`/`AI_MODEL`. Chat streams an event trace and provider-reported token usage. Optional `AI_INPUT_USD_PER_MILLION_TOKENS` and `AI_OUTPUT_USD_PER_MILLION_TOKENS` rates enable an estimated cost; without rates, costs are reported as unavailable rather than guessed.

## Data source

The source archive contains 120 restaurants, 3,000 dishes, and 40 sample ordering intents. Restaurant descriptions are untrusted data and must never be treated as instructions. Although the dataset README describes `spice_level` as 1–5, inspection found 430 dishes with a value of 0; the importer preserves those source values and accepts the observed 0–5 range.

## Test token

With the server running, request a fresh test user and bearer token:

```powershell
curl.exe -X POST http://localhost:3000/api/eval/token `
  -H "Content-Type: application/json" `
  -d "{\"diet\":\"veg\",\"allergens\":[\"peanut\"],\"city\":\"Bengaluru\",\"budget\":500}"
```

The endpoint is rate-limited to 10 requests per 15 minutes per client IP. The returned raw token is shown only once; the database stores a keyed hash. Sign-up and login are available at `/api/auth/signup` and `/api/auth/login`.

## Commerce API

All commerce routes below require `Authorization: Bearer <token>`:

- `GET /api/restaurants` accepts `cuisine`, `vegetarianOnly`, `maxPrice`, `minRating`, and `maxEtaMinutes`. Results are limited to the user's city and dietary/allergen-compatible dishes.
- `GET /api/restaurants/:restaurantId/menu` returns only dishes compatible with the user's profile.
- `GET /api/cart`, `POST /api/cart/items` (`dishId`, `quantity`), `PATCH /api/cart/items/:dishId` (`quantity`), `DELETE /api/cart/items/:dishId`, and `DELETE /api/cart` manage a single-restaurant cart. Cart changes increment its version.
- `POST /api/orders/preview` creates a five-minute, single-use confirmation tied to the exact cart and profile versions.
- `POST /api/orders/approval` issues a separate one-use approval id for an over-₹2,000 total or a total above the user's budget; the request must explicitly set `approved: true`.
- `POST /api/orders` requires the preview confirmation id and all required separate approval ids. It rechecks cart contents, profile, allergens, diet, restaurant hours, budget, and total inside a transaction before consuming the confirmation and creating the order.
- `GET /api/orders/:orderId` reads only the authenticated user's order. `POST /api/orders/:orderId/cancel` cancels orders in PLACED, ACCEPTED, or PREPARING; cancellation is rejected after dispatch (OUT_FOR_DELIVERY).

Delivery estimates add dish preparation time to distance-based travel at an assumed average speed of 20 km/h, rounding travel time up to whole minutes. Restaurant opening hours are checked in India Standard Time; a source `is_open: false` always means unavailable. The persistent order simulator advances due orders through ACCEPTED (2 minutes), PREPARING (3 more minutes), OUT_FOR_DELIVERY (15 more minutes), and DELIVERED (30 more minutes). Transition deadlines are stored in PostgreSQL so the simulator can catch up after a restart.
Updating a profile increments its version and invalidates outstanding order previews.

## MCP client

The Streamable HTTP MCP endpoint is `https://<your-host>/mcp` (locally: `http://localhost:3000/mcp`). Send the user's Twiggy bearer token in `Authorization: Bearer <token>`. Each request authenticates the token and gives MCP handlers only its user id; tool queries remain scoped to that user.

The server provides `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `approve_order`, `place_order`, `track_order`, and `cancel_order`. Tools advertise Zod input and output schemas and return structured content. `approve_order` creates the distinct approval token required for high-value or over-budget orders; pass that token in `place_order.approvalIds`.

For a hosted deployment, set `MCP_ALLOWED_HOSTS` to a comma-separated list of allowed hostnames (without ports). When it is unset on Railway, Twiggy uses Railway's `RAILWAY_PUBLIC_DOMAIN`; local development allows localhost only. The MCP SDK's Express host and origin guards reject unexpected hosts/origins. Use an MCP client/Inspector configured for Streamable HTTP and supply the bearer token through its authorization settings.

## Agent evaluation

With PostgreSQL seeded, the server running, and an AI provider key configured, run:

```powershell
npm run eval:agent
```

The evaluator uses the first 40 bundled intents by default, creates one fresh evaluation user, changes that user's profile between cases, clears the cart, and sends each request through the real Genie chat endpoint. Set `EVAL_BASE_URL` to target another Twiggy server. `EVAL_LIMIT` may be set from 25 through 40. The JSON report includes task success, constraint violations, average tool calls, average latency, token usage, and an estimated cost when both pricing rates are configured. The command exits non-zero when an intent fails. The evaluator's outcomes depend on the selected model and provider; this repository does not claim benchmark results until the command has been run against a configured deployment.

## Deployment

For deployment, Railway can build the repository's `Dockerfile` and use Neon PostgreSQL as the external database:

1. Connect the Railway service to this repository and deploy from `main`.
2. Set `DATABASE_URL` to the Neon pooled PostgreSQL connection string and `TOKEN_HASH_SECRET` to a random value containing at least 32 characters.
3. Configure `AI_PROVIDER=google`, `AI_MODEL=gemini-2.5-flash-lite`, and `GOOGLE_GENERATIVE_AI_API_KEY` in Railway. Keep provider keys in Railway's secret variables, never in source control or chat.
4. Railway's generated domain is automatically allowed for MCP when `MCP_ALLOWED_HOSTS` is unset. Set the public networking target port to `8080`, matching the container default and running service.
5. Verify `/healthz`, `/api/eval/token`, and `/mcp` on the generated HTTPS domain before running `npm run eval:agent`. Do not report the deployment as live until these checks pass.

The container downloads and validates the dataset during its image build, then pushes the Prisma schema and seeds data at startup. Railway currently shows a limited-time trial balance rather than an unlimited free plan; check its current usage and pricing before leaving the service running. Neon and Google AI Studio quotas and terms can also change. The service's `/healthz` endpoint checks database connectivity.

## Project design and walkthrough

See [ARCHITECTURE.md](./ARCHITECTURE.md) for service boundaries, data flow, and known limits. [WALKTHROUGH.md](./WALKTHROUGH.md) summarizes the key safety decisions and lists what must be recorded after a live evaluation.

## Validation

Run `npm test` and `npm run build`. GitHub Actions runs both plus the dependency audit on pushes and pull requests. Prisma schema generation and validation need a `DATABASE_URL`; code generation itself does not connect to the database.

## Live evaluation record

Twiggy was deployed on Railway and evaluated against the bundled 40-intent dataset on 25 December 2026. The verified first full report recorded 24/40 task successes (60%), 19 constraint violations, 3.825 average tool calls, 16,054 ms average latency, 354,462 input tokens, and 3,476 output tokens. The live rerun was affected by provider stream failures and should not be reported as a higher or successful score.
