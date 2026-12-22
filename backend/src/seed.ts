import fs from "fs";
import path from "path";
import { pool } from "./db";

const dataDir = path.join(__dirname, "..", "..", "data");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));

async function main() {
  const restaurants = read("restaurants.json");
  const dishes = read("dishes.json");
  console.log("Loaded files: - seed.ts:11", restaurants.length, "restaurants,", dishes.length, "dishes");

  const client = await pool.connect();
  try {
    await client.query("begin");

    // restaurants: one query using unnest (arrays of columns)
    await client.query(
      `insert into restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
       select * from unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::text[],$6::float8[],$7::float8[],$8::numeric[],$9::text[],$10::boolean[],$11::int[])
       on conflict (id) do update set name=excluded.name, city=excluded.city, cuisine=excluded.cuisine,
         description=excluded.description, lat=excluded.lat, lng=excluded.lng, rating=excluded.rating,
         open_hours=excluded.open_hours, is_open=excluded.is_open, price_band=excluded.price_band`,
      [
        restaurants.map((r: any) => r.id),
        restaurants.map((r: any) => r.name),
        restaurants.map((r: any) => r.city),
        restaurants.map((r: any) => r.cuisine),
        restaurants.map((r: any) => r.description),
        restaurants.map((r: any) => r.lat),
        restaurants.map((r: any) => r.lng),
        restaurants.map((r: any) => r.rating),
        restaurants.map((r: any) => r.open_hours),
        restaurants.map((r: any) => r.is_open),
        restaurants.map((r: any) => r.price_band),
      ]
    );
    console.log("Restaurants done - seed.ts:38");

    // dishes: batches of 500 rows; allergens sent as JSON text and converted to text[]
    const B = 500;
    for (let i = 0; i < dishes.length; i += B) {
      const chunk = dishes.slice(i, i + B);
      await client.query(
        `insert into dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
         select x.id, x.restaurant_id, x.name, x.veg_type, x.jain_friendly, x.spice_level,
                coalesce(array(select jsonb_array_elements_text(x.allergens)), '{}'::text[]),
                x.price, x.prep_minutes, x.rating
         from jsonb_to_recordset($1::jsonb) as x(
           id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
           spice_level int, allergens jsonb, price int, prep_minutes int, rating numeric)
         on conflict (id) do update set restaurant_id=excluded.restaurant_id, name=excluded.name,
           veg_type=excluded.veg_type, jain_friendly=excluded.jain_friendly, spice_level=excluded.spice_level,
           allergens=excluded.allergens, price=excluded.price, prep_minutes=excluded.prep_minutes, rating=excluded.rating`,
        [JSON.stringify(chunk)]
      );
      console.log(`Dishes ${Math.min(i + B, dishes.length)}/${dishes.length} - seed.ts:57`);
    }

    await client.query("commit");
    console.log(`Seeded ${restaurants.length} restaurants, ${dishes.length} dishes. - seed.ts:61`);
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });