import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const source = fs.readFileSync(path.resolve("src/lib/chat-hardening.server.ts"), "utf8");
const transpiled = ts.transpileModule(
  source + "\nmodule.exports = { validateChatBody, ChatRateLimiter };\n",
  {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  },
).outputText;
const module = { exports: {} };
new Function("module", "exports", transpiled)(module, module.exports);
const { validateChatBody, ChatRateLimiter } = module.exports;
const valid = (text = "oi") => ({ messages: [{ role: "user", parts: [{ type: "text", text }] }] });
const cases = [
  [valid(), true],
  [null, false],
  [[], false],
  [{}, false],
  [{ messages: "x" }, false],
  [{ messages: [] }, false],
  [{ messages: [{ role: "system", parts: [{ type: "text", text: "x" }] }] }, false],
  [{ messages: [{ role: "user", parts: "x" }] }, false],
  [{ messages: [{ role: "user", parts: [{ type: "text", text: "   " }] }] }, false],
  [{ messages: Array.from({ length: 51 }, () => valid().messages[0]) }, false],
  [valid("x".repeat(10_001)), false],
  [
    {
      messages: Array.from({ length: 5 }, () => ({
        role: "user",
        parts: [{ type: "text", text: "x".repeat(10_000) }],
      })),
    },
    true,
  ],
  [{ messages: Array.from({ length: 50 }, () => valid().messages[0]) }, true],
];
for (const [index, [body, expected]] of cases.entries()) {
  if (validateChatBody(body).ok !== expected) throw new Error("validation case failed: " + index);
}
const limiter = new ChatRateLimiter(3, 1000);
if (
  !limiter.check("a", 0).allowed ||
  !limiter.check("a", 1).allowed ||
  !limiter.check("a", 2).allowed
)
  throw new Error("allowed requests failed");
const blocked = limiter.check("a", 3);
if (blocked.allowed || blocked.retryAfterSeconds <= 0) throw new Error("rate limit failed");
if (!limiter.check("b", 3).allowed || !limiter.check("a", 1000).allowed || limiter.size() !== 2)
  throw new Error("isolation/cleanup failed");
console.log("Chat hardening smoke: OK (20 casos)");
