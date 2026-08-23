import fs from "node:fs";

const file = process.env.E2E_ZEN_PHRASE_LOG || "/tmp/bolsozen-phase29r2-zen-phrases.jsonl";

export function recordZenPhrase(text: string): void {
  fs.appendFileSync(file, `${JSON.stringify({ text, at: new Date().toISOString() })}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}
