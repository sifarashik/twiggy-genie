import crypto from "crypto";
import { pool, q } from "./db";
import { dietAllows, allergenHits } from "./diet";
import { distanceKm, travelMinutes, CITY_CENTRES } from "./geo";

export const HIGH_VALUE = 2000; // rupees; above this we need an extra explicit confirmation
const CONFIRM_TTL_MS = 5 * 60 * 1000;

export type Refusal = { ok: false; code: string; message: string };
const refuse = (code: string, message: string): Refusal => ({ ok: false, code, message });

const dishSql = `select d.*, r.name as restaurant_name, r.is_open
                 from dishes d join restaurants r on r.id = d.restaurant_id where d.id = $1`;

async function getUser(uid: number) {
  return (await q("select id,city,lat,lng,diet,allergens,budget from users where id=$1", [uid]))[0];
}

// ONE place that decides if a dish is allowed for a user (used by cart, preview and place)
function checkDish(user: any, dish: any): Refusal | null {
  if (!dish.is_open) return refuse("RESTAURANT_CLOSED", `${dish.restaurant_name} is closed right now.`);
  const hits = allergenHits(user.allergens, dish.allergens);
  if (hits.length) return refuse("ALLERGEN", `${dish.name} contains ${hits.join(", ")}, which you are allergic to.`);
  if (!dietAllows(user.diet, dish)) return refuse("DIET", `${dish.name} does not fit your ${user.diet} diet.`);
  return null;
}

export async function dishCheckForUser(uid: number, dish: any) {
  const user = await getUser(uid);
  return checkDish(user, { ...dish, restaurant_name: dish.restaurant_name ?? "This restaurant", is_open: dish.is_open ?? true });
}

export async function viewCart(uid: number) {
  const rows = await q(
    `select c.restaurant_id, r.name as restaurant_name, d.id as dish_id, d.name, d.price, ci.qty
     from carts c
     left join cart_items ci on ci.cart_id = c.id
     left join dishes d on d.id = ci.dish_id
     left join restaurants r on r.id = c.restaurant_id
     where c.user_id = $1 order by d.name`,
    [uid]
  );
  const items = rows
    .filter((r: any) => r.dish_id)
    .map((r: any) => ({ dish_id: r.dish_id, name: r.name, price: r.price, qty: r.qty, line_total: r.price * r.qty }));
  const total = items.reduce((s: number, i: any) => s + i.line_total, 0);
  return {
    restaurant_id: items.length ? rows[0].restaurant_id : null,
    restaurant_name: items.length ? rows[0].restaurant_name : null,
    items,
    total,
    item_count: items.reduce((s: number, i: any) => s + i.qty, 0),
  };
}

export async function addToCart(uid: number, dishId: string, qty = 1, replace = false) {
  if (!Number.isInteger(qty) || qty < 1 || qty > 20) return refuse("BAD_QTY", "Quantity must be between 1 and 20.");
  const user = await getUser(uid);
  const dish = (await q(dishSql, [dishId]))[0];
  if (!dish) return refuse("NOT_FOUND", "Dish not found.");
  const bad = checkDish(user, dish);
  if (bad) return bad;

  const cur = await viewCart(uid);
  const otherRestaurant = cur.items.length > 0 && cur.restaurant_id !== dish.restaurant_id;
  if (otherRestaurant && !replace)
    return refuse(
      "DIFFERENT_RESTAURANT",
      `Your cart has items from ${cur.restaurant_name}. Clear the cart or set replace=true to switch to ${dish.restaurant_name}.`
    );

  const client = await pool.connect();
  try {
    await client.query("begin");
    const c = await client.query(
      `insert into carts (user_id, restaurant_id) values ($1,$2)
       on conflict (user_id) do update set restaurant_id = $2, updated_at = now() returning id`,
      [uid, dish.restaurant_id]
    );
    const cartId = c.rows[0].id;
    if (otherRestaurant) await client.query("delete from cart_items where cart_id=$1", [cartId]);
    await client.query(
      `insert into cart_items (cart_id, dish_id, qty) values ($1,$2,$3)
       on conflict (cart_id, dish_id) do update set qty = least(cart_items.qty + $3, 20)`,
      [cartId, dishId, qty]
    );
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  return { ok: true as const, cart: await viewCart(uid) };
}

// "make it two" -> set quantity. qty 0 removes the dish.
export async function setCartQty(uid: number, dishId: string, qty: number) {
  if (!Number.isInteger(qty) || qty < 0 || qty > 20) return refuse("BAD_QTY", "Quantity must be between 0 and 20.");
  const cart = await viewCart(uid);
  if (!cart.items.find((i: any) => i.dish_id === dishId)) return refuse("NOT_IN_CART", "That dish is not in your cart.");
  const cartId = (await q("select id from carts where user_id=$1", [uid]))[0].id;
  if (qty === 0) await q("delete from cart_items where cart_id=$1 and dish_id=$2", [cartId, dishId]);
  else await q("update cart_items set qty=$3 where cart_id=$1 and dish_id=$2", [cartId, dishId, qty]);
  return { ok: true as const, cart: await viewCart(uid) };
}

export async function clearCart(uid: number) {
  await q("delete from cart_items where cart_id in (select id from carts where user_id=$1)", [uid]);
  await q("update carts set restaurant_id=null where user_id=$1", [uid]);
  return { ok: true as const, cart: await viewCart(uid) };
}

function cartHash(c: { restaurant_id: string | null; items: any[] }) {
  const s = c.restaurant_id + "|" + c.items.map((i) => `${i.dish_id}:${i.qty}`).sort().join(",");
  return crypto.createHash("sha256").update(s).digest("hex");
}

async function etaFor(user: any, restaurantId: string, dishIds: string[]) {
  const r = (await q("select lat,lng from restaurants where id=$1", [restaurantId]))[0];
  const prep = (await q("select max(prep_minutes) as m from dishes where id = any($1)", [dishIds]))[0].m;
  const origin = user.lat != null ? { lat: user.lat, lng: user.lng } : CITY_CENTRES[user.city];
  const travel = origin ? travelMinutes(distanceKm(origin.lat, origin.lng, r.lat, r.lng)) : 20;
  return prep + travel;
}

async function revalidate(user: any, cart: any): Promise<Refusal | null> {
  for (const it of cart.items) {
    const dish = (await q(dishSql, [it.dish_id]))[0];
    const bad = checkDish(user, dish);
    if (bad) return bad;
  }
  return null;
}

// Step 1 of ordering: creates a confirmation id tied to THIS cart, THIS user, 5 minutes
export async function previewOrder(uid: number) {
  const user = await getUser(uid);
  const cart = await viewCart(uid);
  if (!cart.items.length) return refuse("EMPTY_CART", "Your cart is empty.");
  const bad = await revalidate(user, cart);
  if (bad) return bad;

  const eta = await etaFor(user, cart.restaurant_id!, cart.items.map((i: any) => i.dish_id));
  const id = "cf_" + crypto.randomUUID().replace(/-/g, "");
  const expires = new Date(Date.now() + CONFIRM_TTL_MS);
  await q("insert into confirmations (id,user_id,cart_hash,total,expires_at) values ($1,$2,$3,$4,$5)", [
    id, uid, cartHash(cart), cart.total, expires,
  ]);
  return {
    ok: true as const,
    confirmation_id: id,
    expires_at: expires.toISOString(),
    restaurant_name: cart.restaurant_name,
    items: cart.items,
    total: cart.total,
    eta_minutes: eta,
    over_budget: cart.total > user.budget,
    budget: user.budget,
    requires_high_value_confirmation: cart.total > HIGH_VALUE,
  };
}

// Step 2: only works with a valid, unexpired, unused id for the same unchanged cart
export async function placeOrder(
  uid: number,
  confirmationId: string,
  confirmHighValue = false,
  confirmOverBudget = false
) {
  const client = await pool.connect();
  const fail = async (code: string, msg: string) => {
    await client.query("rollback");
    return refuse(code, msg);
  };
  try {
    await client.query("begin");
    const cf = (
      await client.query("select * from confirmations where id=$1 and user_id=$2 for update", [confirmationId, uid])
    ).rows[0];
    if (!cf) return await fail("INVALID_CONFIRMATION", "Unknown confirmation id. Call preview_order first.");
    if (cf.used) return await fail("CONFIRMATION_USED", "This confirmation id was already used.");
    if (new Date(cf.expires_at) < new Date()) return await fail("CONFIRMATION_EXPIRED", "Confirmation expired. Call preview_order again.");

    const user = await getUser(uid);
    const cart = await viewCart(uid);
    if (!cart.items.length || cartHash(cart) !== cf.cart_hash)
      return await fail("CART_CHANGED", "Your cart changed after the preview. Call preview_order again.");
    const bad = await revalidate(user, cart);
    if (bad) return await fail(bad.code, bad.message);
    if (cart.total > HIGH_VALUE && !confirmHighValue)
      return await fail("HIGH_VALUE_CONFIRMATION_REQUIRED", `Order is above Rs ${HIGH_VALUE}. Ask the user again and pass confirm_high_value=true.`);
    if (cart.total > user.budget && !confirmOverBudget)
      return await fail("OVER_BUDGET_CONFIRMATION_REQUIRED", `Total Rs ${cart.total} is above the user's budget of Rs ${user.budget}. Ask the user to confirm, then pass confirm_over_budget=true.`);

    const eta = await etaFor(user, cart.restaurant_id!, cart.items.map((i: any) => i.dish_id));
    const o = await client.query(
      `insert into orders (user_id, restaurant_id, items, total, eta_minutes)
       values ($1,$2,$3::jsonb,$4,$5) returning id`,
      [uid, cart.restaurant_id, JSON.stringify(cart.items), cart.total, eta]
    );
    await client.query("update confirmations set used=true where id=$1", [confirmationId]);
    await client.query("delete from cart_items where cart_id in (select id from carts where user_id=$1)", [uid]);
    await client.query("update carts set restaurant_id=null where user_id=$1", [uid]);
    await client.query("commit");
    return { ok: true as const, order_id: o.rows[0].id, status: "PLACED", total: cart.total, eta_minutes: eta };
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

// ---------- order status simulator ----------
// Time-based and computed when someone reads the order, so it also works when the free server was asleep.
const STAGES: [string, number][] = [
  ["PLACED", 0],
  ["ACCEPTED", 15],
  ["PREPARING", 45],
  ["OUT_FOR_DELIVERY", 105],
  ["DELIVERED", 195],
]; // seconds after the order was placed (accelerated for demos)

function simulatedStatus(createdAt: Date) {
  const s = (Date.now() - createdAt.getTime()) / 1000;
  let st = "PLACED";
  for (const [name, t] of STAGES) if (s >= t) st = name;
  return st;
}

async function syncOrder(row: any) {
  if (row.status === "CANCELLED" || row.status === "DELIVERED") return row;
  const st = simulatedStatus(new Date(row.created_at));
  if (st !== row.status) {
    await q("update orders set status=$2, status_updated_at=now() where id=$1 and status not in ('CANCELLED','DELIVERED')", [row.id, st]);
    return { ...row, status: st };
  }
  return row;
}

const shape = (o: any) => ({
  order_id: o.id,
  status: o.status,
  restaurant_id: o.restaurant_id,
  items: o.items,
  total: o.total,
  eta_minutes: o.eta_minutes,
  placed_at: o.created_at,
});

export async function trackOrder(uid: number, orderId: number) {
  const row = (await q("select * from orders where id=$1 and user_id=$2", [orderId, uid]))[0];
  if (!row) return refuse("NOT_FOUND", "Order not found.");
  return { ok: true as const, ...shape(await syncOrder(row)) };
}

export async function listOrders(uid: number) {
  const rows = await q("select * from orders where user_id=$1 order by id desc limit 20", [uid]);
  const out = [];
  for (const r of rows) out.push(shape(await syncOrder(r)));
  return out;
}

export async function cancelOrder(uid: number, orderId: number) {
  const row = (await q("select * from orders where id=$1 and user_id=$2", [orderId, uid]))[0];
  if (!row) return refuse("NOT_FOUND", "Order not found.");
  const cur = await syncOrder(row);
  if (!["PLACED", "ACCEPTED"].includes(cur.status))
    return refuse("NOT_CANCELLABLE", `Order is ${cur.status} and can no longer be cancelled.`);
  const u = await q(
    "update orders set status='CANCELLED', status_updated_at=now() where id=$1 and status in ('PLACED','ACCEPTED') returning *",
    [orderId]
  );
  if (!u[0]) return refuse("NOT_CANCELLABLE", "Order can no longer be cancelled.");
  return { ok: true as const, ...shape(u[0]) };
}