import readline from "readline";
import { runChat } from "./agent";

const BASE = `http://127.0.0.1:${process.env.PORT || 4000}`;

async function main() {
  const profile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 };
  const r = await fetch(`${BASE}/api/eval/token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile),
  });
  const { token } = (await r.json()) as any;
  const userId = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString()).uid;
  console.log("Genie CLI. Profile: - chat-cli.ts:13", JSON.stringify(profile), "\nType a message (Ctrl+C to exit)\n");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = () => rl.question("\nyou> ", async (line) => {
    if (!line.trim()) return ask();
    let reply = "";
    await runChat(userId, token, line, (ev, d) => {
      if (ev === "token") reply += d.text;
      if (ev === "tool_call - chat-cli.ts:21") console.log(`  [tool] ${d.name} ${JSON.stringify(d.args)}`);
      if (ev === "tool_result - chat-cli.ts:22") console.log(`  [result] ${d.name} ok=${d.ok} ${d.code ?? ""}`);
    }).catch((e) => console.error("ERROR: - chat-cli.ts:23", e.message));
    console.log(`\ngenie> ${reply} - chat-cli.ts:24`);
    ask();
  });
  ask();
}
main();