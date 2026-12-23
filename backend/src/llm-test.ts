import "dotenv/config";
import OpenAI from "openai";

const llm = new OpenAI({ apiKey: process.env.GROQ_API_KEY, baseURL: "https://api.groq.com/openai/v1" });
const MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

async function main() {
  console.log("Model: - llm-test.ts:8", MODEL);
  const r = await llm.chat.completions.create({
    model: MODEL,
    messages: [{ role: "user", content: "Say hi in one short sentence." }],
  });
  console.log("RAW: - llm-test.ts:13", JSON.stringify(r.choices[0], null, 2));
}
main().catch((e) => console.error("ERROR: - llm-test.ts:15", e.status, e.message));