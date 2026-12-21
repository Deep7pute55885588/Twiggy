# Twiggy Genie

Twiggy Genie is a safe food-ordering assistant backed by Twiggy's restaurant and menu dataset.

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

## Validation

Run `npm test` and `npm run build`. GitHub Actions runs both plus the dependency audit on pushes and pull requests. Prisma schema generation and validation need a `DATABASE_URL`; code generation itself does not connect to the database.
