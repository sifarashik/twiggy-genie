import "dotenv/config";
import path from "path";
import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { q } from "./db";
import { signToken, verifyToken, requireAuth } from "./auth";
import { distanceKm, travelMinutes, CITY_CENTRES } from "./geo";
import { dietAllows, allergenHits } from "./diet";
import { addToCart, setCartQty, clearCart, viewCart, previewOrder, placeOrder, trackOrder, listOrders, cancelOrder } from "./cart";
import { buildMcpServer } from "./mcp";
import { runChat, resetSession } from "./agent";

const app = express();
app.use(cors());
app.use(express.json());

// Genie web UI (backend/public/index.html) is served at "/"
app.use(express.static(path.join(__dirname, "..", "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

// ---------- auth ----------
const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().optional(),
});

app.post("/api/auth/signup", async (req, res) => {
  const p = signupSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.flatten() });
  const hash = await bcrypt.hash(p.data.password, 10);
  try {
    const rows = await q(
      "insert into users (email,password_hash,name) values ($1,$2,$3) returning id",
      [p.data.email.toLowerCase(), hash, p.data.name ?? null]
    );
    res.json({ token: signToken(rows[0].id) });
  } catch {
    res.status(409).json({ error: "email already registered" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  const rows = await q("select id,password_hash from users where email=$1", [String(email || "").toLowerCase()]);
  if (!rows[0] || !(await bcrypt.compare(String(password || ""), rows[0].password_hash)))
    return res.status(401).json({ error: "invalid credentials" });
  res.json({ token: signToken(rows[0].id) });
});

// ---------- profile ----------
const profileSchema = z.object({
  name: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().optional(),
});

app.get("/api/profile", requireAuth, async (req, res) => {
  const rows = await q(
    "select id,email,name,address,city,lat,lng,diet,allergens,budget from users where id=$1",
    [(req as any).userId]
  );
  res.json(rows[0]);
});

app.put("/api/profile", requireAuth, async (req, res) => {
  const p = profileSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.flatten() });
  const d = p.data;
  const rows = await q(
    `update users set
       name=coalesce($2,name), address=coalesce($3,address), city=coalesce($4,city),
       lat=coalesce($5,lat), lng=coalesce($6,lng), diet=coalesce($7,diet),
       allergens=coalesce($8,allergens), budget=coalesce($9,budget)
     where id=$1
     returning id,email,name,address,city,lat,lng,diet,allergens,budget`,
    [(req as any).userId, d.name, d.address, d.city, d.lat, d.lng, d.diet, d.allergens, d.budget]
  );
  res.json(rows[0]);
});

// ---------- eval token (used by the graders) ----------
const evalSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("nonveg"),
  allergens: z.array(z.string()).default([]),
  city: z.string().optional(),
  budget: z.number().int().positive().default(500),
});

app.post("/api/eval/token", async (req, res) => {
  const p = evalSchema.safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: p.error.flatten() });
  const d = p.data;
  const c = d.city ? CITY_CENTRES[d.city] : undefined;
  const email = `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@eval.twiggy.local`;
  const hash = await bcrypt.hash(Math.random().toString(36), 4);
  const rows = await q(
    `insert into users (email,password_hash,city,lat,lng,diet,allergens,budget)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [email, hash, d.city ?? null, c?.lat ?? null, c?.lng ?? null, d.diet, d.allergens, d.budget]
  );
  res.json({ token: signToken(rows[0].id) });
});

// ---------- search ----------
app.get("/api/restaurants", requireAuth, async (req, res) => {
  const u = (await q("select city,lat,lng,diet,allergens from users where id=$1", [(req as any).userId]))[0];
  const city = String(req.query.city || u.city || "");
  const cuisine = req.query.cuisine ? String(req.query.cuisine).toLowerCase() : null;
  const minRating = req.query.min_rating ? Number(req.query.min_rating) : 0;
  const maxEta = req.query.max_eta ? Number(req.query.max_eta) : null;
  const openOnly = req.query.open_only !== "false";

  const rows = await q(
    `select r.*, 
       (select min(prep_minutes) from dishes d where d.restaurant_id=r.id) as min_prep
     from restaurants r
     where ($1 = '' or r.city = $1)
       and ($2::text is null or lower(r.cuisine) = $2)
       and r.rating >= $3
       and ($4::boolean = false or r.is_open = true)`,
    [city, cuisine, minRating, openOnly]
  );

  const origin = u.lat != null ? { lat: u.lat, lng: u.lng } : CITY_CENTRES[city];
  const out = rows
    .map((r: any) => {
      const km = origin ? distanceKm(origin.lat, origin.lng, r.lat, r.lng) : null;
      const eta = r.min_prep + (km != null ? travelMinutes(km) : 20);
      return { ...r, distance_km: km != null ? Math.round(km * 10) / 10 : null, eta_minutes: eta };
    })
    .filter((r: any) => maxEta == null || r.eta_minutes <= maxEta)
    .sort((a: any, b: any) => a.eta_minutes - b.eta_minutes);

  res.json(out);
});

// ---------- menu ----------
app.get("/api/restaurants/:id/menu", requireAuth, async (req, res) => {
  const user = (await q("select diet,allergens from users where id=$1", [(req as any).userId]))[0];
  const r = (
    await q("select id,name,city,cuisine,rating::float8 as rating,is_open,open_hours from restaurants where id=$1", [
      String(req.params.id),
    ])
  )[0];
  if (!r) return res.status(404).json({ error: "restaurant not found" });

  const maxPrice = req.query.max_price ? Number(req.query.max_price) : null;
  const maxSpice = req.query.max_spice ? Number(req.query.max_spice) : null;
  const minSpice = req.query.min_spice ? Number(req.query.min_spice) : null;
  const safeOnly = req.query.safe_only === "true";

  const rows = await q(
    `select id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating::float8 as rating
     from dishes where restaurant_id=$1 order by id`,
    [r.id]
  );
  let dishes = rows.map((d: any) => {
    const hits = allergenHits(user.allergens, d.allergens);
    const dietOk = dietAllows(user.diet, d);
    return {
      ...d,
      safe_for_you: hits.length === 0 && dietOk,
      unsafe_reason: hits.length ? `contains ${hits.join(", ")}` : !dietOk ? `not ${user.diet}` : null,
    };
  });
  if (maxPrice != null) dishes = dishes.filter((d: any) => d.price <= maxPrice);
  if (maxSpice != null) dishes = dishes.filter((d: any) => d.spice_level <= maxSpice);
  if (minSpice != null) dishes = dishes.filter((d: any) => d.spice_level >= minSpice);
  if (safeOnly) dishes = dishes.filter((d: any) => d.safe_for_you);
  res.json({ restaurant: r, dishes });
});

// ---------- cart & orders ----------
const uid = (req: any) => req.userId as number;
const send = (res: any, r: any) => res.status(r && r.ok === false ? 422 : 200).json(r);

app.get("/api/cart", requireAuth, async (req, res) => res.json(await viewCart(uid(req))));

app.post("/api/cart/items", requireAuth, async (req, res) => {
  const { dish_id, qty, replace } = req.body || {};
  send(res, await addToCart(uid(req), String(dish_id || ""), qty == null ? 1 : Number(qty), !!replace));
});

app.put("/api/cart/items/:dishId", requireAuth, async (req, res) => {
  send(res, await setCartQty(uid(req), String(req.params.dishId), Number(req.body?.qty)));
});

app.delete("/api/cart", requireAuth, async (req, res) => send(res, await clearCart(uid(req))));

app.post("/api/orders/preview", requireAuth, async (req, res) => send(res, await previewOrder(uid(req))));

app.post("/api/orders", requireAuth, async (req, res) => {
  const { confirmation_id, confirm_high_value, confirm_over_budget } = req.body || {};
  send(res, await placeOrder(uid(req), String(confirmation_id || ""), !!confirm_high_value, !!confirm_over_budget));
});

app.get("/api/orders", requireAuth, async (req, res) => res.json(await listOrders(uid(req))));
app.get("/api/orders/:id", requireAuth, async (req, res) => send(res, await trackOrder(uid(req), Number(req.params.id))));
app.post("/api/orders/:id/cancel", requireAuth, async (req, res) => send(res, await cancelOrder(uid(req), Number(req.params.id))));

// ---------- MCP (Streamable HTTP, stateless, bearer token per user) ----------
app.post("/mcp", async (req, res) => {
  const h = req.headers.authorization || "";
  const userId = h.startsWith("Bearer ") ? verifyToken(h.slice(7)) : null;
  if (!userId) {
    return res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized: send Authorization: Bearer <token>" }, id: null });
  }
  try {
    const server = buildMcpServer(userId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error("MCP error - index.ts:224", e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  }
});
const notAllowed = (_req: any, res: any) =>
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
app.get("/mcp", notAllowed);
app.delete("/mcp", notAllowed);

// ---------- Genie chat (SSE stream) ----------
app.post("/api/chat", requireAuth, async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  const emit = (event: string, data: any) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const token = String(req.headers.authorization || "").slice(7);
  try {
    await runChat(uid(req), token, String(req.body?.message || "").slice(0, 1000), emit);
  } catch (e: any) {
    console.error("chat error - index.ts:244", e?.busy ? "all models busy" : e);
    emit("error", {
      message: e?.busy
        ? "Genie is very busy right now (free AI quota reached). Please try again in a few minutes."
        : "Genie hit a problem. Please try again.",
    });
  }
  emit("done", {});
  res.end();
});

app.post("/api/chat/reset", requireAuth, (req, res) => {
  resetSession(uid(req));
  res.json({ ok: true });
});

const PORT = Number(process.env.PORT) || 4000;
app.listen(PORT, () => console.log(`Twiggy API on :${PORT} - index.ts:261`));