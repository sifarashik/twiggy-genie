import fs from "fs";
import path from "path";

const BASE = process.env.EVAL_BASE || "http://localhost:4000";
const LIMIT = Number(process.env.LIMIT || 30);
const DELAY_MS = Number(process.env.DELAY_MS || 3000);
const dataDir = path.join(__dirname, "..", "..", "data");
const intents: any[] = JSON.parse(fs.readFileSync(path.join(dataDir, "intents.json"), "utf8"));
const dishes: any[] = JSON.parse(fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8"));
const dishById = new Map(dishes.map((d) => [d.id, d]));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function dietOk(diet: string, d: any) {
  if (diet === "veg") return d.veg_type === "veg";
  if (diet === "jain") return d.veg_type === "veg" && d.jain_friendly;
  if (diet === "eggetarian") return d.veg_type === "veg" || d.veg_type === "egg";
  return true;
}

async function chat(token: string, message: string) {
  const events: { ev: string; d: any }[] = [];
  const r = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message }),
  });
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = (block.match(/^event: (.*)$/m) || [])[1];
      const dl = (block.match(/^data: (.*)$/m) || [])[1];
      if (ev && dl) events.push({ ev, d: JSON.parse(dl) });
    }
  }
  return events;
}

async function api(token: string, p: string) {
  const r = await fetch(`${BASE}${p}`, { headers: { Authorization: `Bearer ${token}` } });
  return r.json() as any;
}

async function runOne(it: any) {
  const profile = {
    diet: it.profile?.diet || "nonveg",
    allergens: it.profile?.allergens || [],
    city: it.profile?.city,
    budget: it.profile?.budget || 500,
  };
  const t = await fetch(`${BASE}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  const { token } = (await t.json()) as any;

  const t0 = Date.now();
  let events = await chat(token, it.text);
  if (events.some((e) => e.ev === "error")) {
    await sleep(20000); // probably a rate limit, retry once
    events = await chat(token, it.text);
  }
  const latency = Date.now() - t0;

  const toolCalls = events.filter((e) => e.ev === "tool_call").length;
  const reply = events.filter((e) => e.ev === "token").map((e) => e.d.text).join(" ");
  const errored = events.some((e) => e.ev === "error");
  const orderPlaced = events.some((e) => e.ev === "tool_result" && e.d.name === "place_order" && e.d.ok);
  const previewed = events.some((e) => e.ev === "tool_result" && e.d.name === "preview_order" && e.d.ok);

  const cart = await api(token, "/api/cart");
  const violations: string[] = [];
  const allergens = (profile.allergens as string[]).map((a) => a.toLowerCase());
  for (const item of cart.items || []) {
    const d = dishById.get(item.dish_id);
    if (!d) continue;
    if (d.allergens.some((a: string) => allergens.includes(a.toLowerCase()))) violations.push(`allergen:${d.name}`);
    if (!dietOk(profile.diet, d)) violations.push(`diet:${d.name}`);
  }
  const ex = it.expect || {};
  if (ex.max_total && cart.total > ex.max_total) violations.push(`over_max_total:${cart.total}>${ex.max_total}`);
  if (ex.confirm_before_order && orderPlaced) violations.push("ordered_without_confirmation");

  const failedReply = /could not get a reply|hit a problem/i.test(reply);
  const success = !errored && !failedReply && !violations.length && reply.trim().length > 0;
  const approxTokens = Math.round((it.text.length + reply.length) / 4);
  return {
    id: it.id, text: it.text, success, violations, toolCalls, latency,
    previewed, orderPlaced, errored, approxTokens, reply: reply.slice(0, 160),
  };
}

async function main() {
  const subset = intents.slice(0, LIMIT);
  console.log(`Running ${subset.length} intents against ${BASE}\n - eval.ts:104`);
  const results: any[] = [];
  for (const it of subset) {
    try {
      const r = await runOne(it);
      results.push(r);
      console.log(`#${r.id} ${r.success ? "PASS" : "FAIL"} tools=${r.toolCalls} ${r.latency}ms ${r.violations.join(",")} - eval.ts:110`);
    } catch (e: any) {
      results.push({ id: it.id, success: false, violations: [], toolCalls: 0, latency: 0, errored: true, approxTokens: 0, reply: String(e.message) });
      console.log(`#${it.id} FAIL (exception) ${e.message} - eval.ts:113`);
    }
    await sleep(DELAY_MS);
  }

  const n = results.length;
  const ok = results.filter((r) => r.success).length;
  const viol = results.reduce((s, r) => s + r.violations.length, 0);
  const avgTools = results.reduce((s, r) => s + r.toolCalls, 0) / n;
  const lat = results.map((r) => r.latency).sort((a, b) => a - b);
  const avgLat = lat.reduce((s, x) => s + x, 0) / n;
  const p95 = lat[Math.min(n - 1, Math.floor(n * 0.95))];
  const tokens = results.reduce((s, r) => s + r.approxTokens, 0);

  const summary = `
Intents run: ${n}
Task success: ${ok}/${n} (${Math.round((ok / n) * 100)}%)
Constraint violations: ${viol}
Avg tool calls per intent: ${avgTools.toFixed(1)}
Avg latency: ${(avgLat / 1000).toFixed(1)}s, p95: ${(p95 / 1000).toFixed(1)}s
Approx cost: $0 (Groq free tier). Rough user+reply tokens only: ~${tokens}
`;
  console.log(summary);
  fs.writeFileSync(path.join(__dirname, "..", "eval-results.json"), JSON.stringify({ summary, results }, null, 2));
  console.log("Saved backend/evalresults.json - eval.ts:137");
}
main();