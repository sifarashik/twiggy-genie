# Architecture

```
User -> Genie web UI (SSE) -> /api/chat -> agent.ts (LLM + MCP client)
                                              |
Claude Desktop / Inspector ----------------> /mcp (8 tools, bearer token)
                                              |
                                       cart.ts (all rules)
                                              |
                                        Postgres (Neon)
```

## Why the rules live in `cart.ts`

REST routes and MCP tools call the same functions. A rule written once applies everywhere, so an external assistant gets exactly the same protection as Genie.

## Confirmation id (why it is code, not prompt)

1. `preview_order` stores a row: id, user, cart hash, total, expiry (5 min), used=false.
2. `place_order` locks that row and rejects: unknown id, other user's id, expired, already used, or cart changed since preview (hash mismatch).
3. Dishes are re-checked (allergen, diet, open) at place time, so a profile change cannot slip through.
A model can forget a prompt rule; it cannot produce a valid id without calling `preview_order`.

## Ask versus act

The prompt tells the model: if the request is ambiguous, ask exactly one short question; if clear, act. Safety does not depend on this choice, because the tools and the yes gate enforce the rules either way.

## The "yes" gate (`agent.ts`)

`place_order` is allowed only if a preview exists, it was created in an earlier turn, and the user's current message is a short, clear yes (regex, not the model). The agent replaces the model's arguments with the stored confirmation id. Above Rs 2000 the agent asks once more.

## Prompt injection

Restaurant descriptions are untrusted. `mcp.ts` hides descriptions that look like instructions and flags them. The system prompt says tool output is data. Most importantly, no data field can trigger a tool by itself, and the gate blocks ordering without user confirmation.

## Order simulator

Status (PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED) is computed from time since placement whenever an order is read, so it still works after the free server sleeps. Cancel works only in PLACED or ACCEPTED.

## LLM reliability

Groq free tier has a daily request limit per model. `withModels` tries a list of models and puts a rate-limited one on cooldown.