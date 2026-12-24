# Twiggy Genie

Order food from any MCP-capable AI assistant, or from Genie, Twiggy's own web agent. Both use the same 8 MCP tools and the same guardrails.

**Live app (Genie):** https://twiggy-genie-vssi.onrender.com
**MCP endpoint:** https://twiggy-genie-vssi.onrender.com/mcp
**Health:** https://twiggy-genie-vssi.onrender.com/health

> The server runs on Render's free tier. The first request after idle can take 30-50 seconds.

## Architecture (short)

1. **Commerce API** (Express + Postgres on Neon): restaurants, menus, carts, orders, order simulator.
2. **MCP server** (`/mcp`, Streamable HTTP, stateless, bearer token per user): 8 typed tools.
3. **Genie** (web chat, SSE streaming, tool-call trace, live cart panel): an MCP client that uses the same tools.

Details: see [ARCHITECTURE.md](ARCHITECTURE.md).

## Get a test token

```bash
curl -X POST https://twiggy-genie-vssi.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response: `{"token":"..."}`. It creates a fresh user with that profile. Use it as `Authorization: Bearer <token>` on `/mcp` and `/api/*`.

## Connect an MCP client

- **MCP Inspector:** transport Streamable HTTP, URL `https://twiggy-genie-vssi.onrender.com/mcp`, add header `Authorization: Bearer <token>`.
- Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## Safety, enforced in code (not only in the prompt)

| Rule | Where |
|---|---|
| `place_order` needs a valid confirmation id from `preview_order` (right user, not expired (5 min), not used, cart unchanged via hash) | `backend/src/cart.ts` |
| Allergen and diet (veg, jain, eggetarian, nonveg) checks on add, preview and place | `cart.ts`, `diet.ts` |
| Over the user's budget needs an explicit confirm flag | `cart.ts` |
| Above Rs 2000 needs a second explicit confirmation | `cart.ts`, `agent.ts` |
| Closed restaurants cannot take orders | `cart.ts` |
| Genie never places an order in the same turn as the preview, and only after a clear "yes"; the agent injects the real confirmation id | `agent.ts` |
| Restaurant text is treated as data; instruction-like descriptions are hidden from tool output | `mcp.ts` |

## Run locally

```bash
cd backend
npm install
# create backend/.env with DATABASE_URL, JWT_SECRET, GROQ_API_KEY
npx tsx src/migrate.ts
npx tsx src/seed.ts
npm run dev
```

Open http://localhost:4000.

## Evals

Script: `backend/src/eval.ts` runs intents from `data/intents.json` end to end through `/api/chat`.

```bash
cd backend
$env:LIMIT="25"; $env:DELAY_MS="15000"; npx tsx src/eval.ts   # PowerShell
```

Reports task success, constraint violations (allergen, diet, budget, ordered without confirmation), average tool calls, latency and approximate cost. Raw results: `backend/eval-results.json`.

### Results

_TODO: paste the real numbers from the final run here (intents run, success %, violations, avg tool calls, avg latency, p95)._

**First run (honest note):** 5/30 passed with 0 constraint violations. The failures were Groq free-tier rate limits and Render restarts, not guardrail failures. I then added multi-model fallback and re-ran with slower pacing.

## Known limits

- Free LLM tier (Groq): about 100 requests per day per model. Genie falls back across 3 models and shows a "busy" message if all are exhausted.
- Eval cost is $0 (free tier); token counts are rough estimates (characters / 4).
- Single-turn eval: it checks guardrails and the confirmation rule, not full multi-turn conversations.