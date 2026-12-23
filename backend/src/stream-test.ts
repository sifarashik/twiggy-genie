import "dotenv/config";
import OpenAI from "openai";

const llm = new OpenAI({ apiKey: process.env.GROQ_API_KEY, baseURL: "https://api.groq.com/openai/v1" });
const MODEL = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";

async function main() {
  console.log("Model: - stream-test.ts:8", MODEL);
  const stream: any = await llm.chat.completions.create({
    model: MODEL,
    messages: [{ role: "user", content: "Say hi in one short sentence." }],
    stream: true,
  });
  let n = 0;
  for await (const chunk of stream) {
    n++;
    if (n <= 6) console.log("CHUNK - stream-test.ts:17", n, JSON.stringify(chunk.choices?.[0]));
  }
  console.log("total chunks: - stream-test.ts:19", n);
}
main().catch((e) => console.error("ERROR: - stream-test.ts:21", e.status, e.message));