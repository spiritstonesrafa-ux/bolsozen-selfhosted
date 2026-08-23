import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const source = fs.readFileSync(path.resolve("src/lib/chat-context.ts"), "utf8");
const transpiled = ts.transpileModule(
  source +
    "\nmodule.exports = { selectChatContext, CHAT_CONTEXT_MAX_MESSAGES, CHAT_CONTEXT_MAX_CHARS };\n",
  {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  },
).outputText;
const module = { exports: {} };
new Function("module", "exports", transpiled)(module, module.exports);
const { selectChatContext, CHAT_CONTEXT_MAX_MESSAGES, CHAT_CONTEXT_MAX_CHARS } = module.exports;

const message = (role, text) => ({ role, parts: [{ type: "text", text }] });
const chars = (messages) =>
  messages.reduce(
    (total, current) =>
      total +
      current.parts.reduce(
        (sum, part) => sum + (typeof part.text === "string" ? part.text.length : 0),
        0,
      ),
    0,
  );
const assert = (condition, name) => {
  if (!condition) throw new Error(name);
};

const small = [message("user", "a"), message("assistant", "b"), message("user", "c")];
const selectedSmall = selectChatContext(small);
assert(selectedSmall !== small && selectedSmall.length === 3, "small history");
assert(selectedSmall.map((item) => item.parts[0].text).join("") === "abc", "chronological order");
assert(small.length === 3, "source not mutated");

const many = Array.from({ length: 25 }, (_, index) =>
  message(index % 2 ? "assistant" : "user", String(index)),
);
const selectedMany = selectChatContext(many);
assert(selectedMany.length <= CHAT_CONTEXT_MAX_MESSAGES, "message window");
assert(selectedMany.at(-1).parts[0].text === "24", "latest preserved");
assert(selectedMany.at(0).parts[0].text === "5", "oldest dropped first");

const large = Array.from({ length: 8 }, (_, index) =>
  message(index === 7 ? "user" : "assistant", "x".repeat(5_000)),
);
const selectedLarge = selectChatContext(large);
assert(chars(selectedLarge) <= CHAT_CONTEXT_MAX_CHARS, "character window");
assert(selectedLarge.at(-1).parts[0].text.length === 5_000, "message not cut");
assert(selectedLarge.length === 6, "large history reduction");

assert(selectChatContext([]).length === 0, "empty history");
assert(selectChatContext([message("user", "latest")]).length === 1, "single user");
assert(
  selectedMany.some((item) => item.role === "assistant") &&
    selectedMany.some((item) => item.role === "user"),
  "alternating roles",
);
assert(chars(selectedSmall) < CHAT_CONTEXT_MAX_CHARS, "below char window");
console.log("Chat context smoke: OK (12 casos)");
