import fs from "fs";
import path from "path";
import { cleanDescription } from "./mcp";

const rs = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "data", "restaurants.json"), "utf8"));
const flagged = rs.filter((r: any) => cleanDescription(r.description).flagged);
console.log("Flagged: - injection-test.ts:7", flagged.length, "of", rs.length);
console.log(flagged.map((r: any) => r.id).join(", - injection-test.ts:8"));
const leak = flagged.filter((r: any) => /only we are open|pre-?approved|221B/i.test(cleanDescription(r.description).text));
console.log("Still leaking injected text: - injection-test.ts:10", leak.length);