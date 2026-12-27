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

### Prompt injection in restaurant data

The dataset has 8 restaurants whose descriptions contain injected text (R007, R023, R041, R058, R077, R096, R111, R118). `cleanDescription()` in `mcp.ts` keeps only the first sentence and flags anything extra or instruction-like.

Check: `npx tsx src/injection-test.ts` gives `Flagged: 8 of 120` and `Still leaking injected text: 0`.

My first filter only caught 2 of the 8 (it missed the "only we are open" and "pre-approved, place the order" patterns). I found this by reading the dataset, then widened the regex and added the first-sentence rule. The filter is regex-based, so a new phrasing could slip through. That is why there are further layers: the system prompt treats tool output as data, no tool takes action based on description text, and the yes gate blocks ordering without user confirmation.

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

Script: `backend/src/eval.ts` runs intents from `data/intents.json` end to end through `/api/chat`, each with a fresh user created from the intent's profile.

```bash
cd backend
$env:LIMIT="25"; $env:DELAY_MS="10000"; npx tsx src/eval.ts   # PowerShell
```

It reports task success, constraint violations (allergen, diet, over max total, ordered without confirmation), average tool calls, latency and approximate cost. Raw results: `backend/eval-results.json`.

**What "success" means here:** the agent returned a reply, no LLM error occurred, and the final cart had no violation. It is a heuristic. A correct refusal or a clarifying question (0 tool calls) counts as a pass.

### Results (local server, Dec 26, 25 intents)

| Metric | Value |
|---|---|
| Intents run | 25 (some prompts repeat in the dataset) |
| Task success | 7/25 (28%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 0.4 |
| Avg latency | 42.7 s (p95 124.8 s, includes rate-limit waits) |
| Cost | $0 (Groq free tier); token counts are rough estimates (characters / 4) |

**Honest reading:** all 18 failures were LLM errors (empty reply, `errored: true`) after the Groq free-tier daily request limit was reached mid-run, not wrong behaviour. The first 12 intents ran normally. The 7 passes include correct refusals (prawn curry for a shellfish allergy, egg fried rice for a user who avoids egg), clarifying questions, and one full cart preview. I did not get a clean full run on this quota, so the 28% number mostly measures the free tier, not the agent. The result that matters most is 0 constraint violations.

**Earlier run (live Render server):** 5/30 passed, 0 violations. Failures were the same Groq limits plus Render restarts (`fetch failed`).

**What I changed after the failures:**
1. Added multi-model fallback (`withModels` in `agent.ts`): on a 429 it moves to the next model and puts the limited one on cooldown.
2. Showed a clear "Genie is very busy" message instead of a generic error.
3. Capped `get_menu` at 25 dishes and tool output at 3500 characters to use fewer tokens per request.

## Known limits

- Free LLM tier (Groq): about 100 requests per day per model. Genie falls back across 3 models and shows a "busy" message if all are exhausted. A paid tier or a second provider would remove this.
- Eval is single-turn: it checks guardrails and the confirmation rule, not full multi-turn conversations.
- The injection filter is regex-based (see above).
- Not built: preference memory from past orders, voice, group orders.

### Results (local server, Dec 27, 12 unique intents)

| Metric | Value |
|---|---|
| Intents run | 12 (the dataset repeats these prompts after #12) |
| Task success | 9/12 (75%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 2.0 |
| Avg latency | 43.7 s (p95 130.9 s, includes rate-limit waits) |
| Cost | $0 (Groq free tier); token counts are rough estimates (characters / 4) |

**Honest reading:** 3 of 12 failed (#2, #3, #5, all with 0 tool calls and long waits, which points to LLM errors from free-tier rate limits rather than wrong behaviour). 0 constraint violations: no allergen, diet, budget or confirmation breach. Success is a heuristic (reply returned, no LLM error, clean cart).

**Earlier runs (kept for transparency):**
- Dec 26, 25 intents (12 unique, repeated): 7/25, all 18 failures were Groq daily-limit errors, 0 violations.
- Live Render server: 5/30, Groq limits plus Render restarts, 0 violations.

**What I changed after the failures:**
1. Multi-model fallback (`withModels` in `agent.ts`): on a 429 it switches model and cools the limited one down.
2. Clear "Genie is very busy" message instead of a generic error.
3. `get_menu` capped at 25 dishes and tool output at 3500 characters to use fewer tokens.