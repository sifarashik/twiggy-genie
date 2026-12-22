import "dotenv/config";
import { Pool } from "pg";

const url = process.env.DATABASE_URL;
console.log("DATABASE_URL set? - db-test.ts:5", !!url);
if (url) {
  console.log("Starts with: - db-test.ts:7", url.slice(0, 13));
  console.log("Host: - db-test.ts:8", url.split("@")[1]?.split("/")[0]);
  console.log("Ends with: - db-test.ts:9", url.slice(-20));
}

const pool = new Pool({ connectionString: url });

async function main() {
  const r = await pool.query("select now() as time");
  console.log("Connected! Server time: - db-test.ts:16", r.rows[0].time);
  await pool.end();
}

main().catch((e) => {
  console.error("Connection failed: - db-test.ts:21", e);
  process.exit(1);
});