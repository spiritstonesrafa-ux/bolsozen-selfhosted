import fs from "node:fs";
import path from "node:path";

const localFile = path.resolve(process.cwd(), ".env.e2e.local");
const isolationFile =
  process.env.E2E_ISOLATION_FILE || path.resolve(process.cwd(), ".e2e-isolation.env");
const projectEnvFile = path.resolve(process.cwd(), ".env");
const publicKeys = new Set([
  "VITE_SUPABASE_URL",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
]);

function readEnvFile(filePath: string, allowProjectPublicKeys: boolean): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const values: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    const allowed =
      key.startsWith("E2E_") && !key.includes("SECRET") && !key.includes("SERVICE_ROLE");
    if (!allowed && !(allowProjectPublicKeys && publicKeys.has(key))) continue;
    values[key] = line
      .slice(separator + 1)
      .trim()
      .replace(/^['"]|['"]$/g, "");
  }
  return values;
}

export function loadE2EEnv(): void {
  const values = {
    ...readEnvFile(projectEnvFile, true),
    ...readEnvFile(localFile, false),
    ...readEnvFile(isolationFile, false),
  };
  for (const [key, value] of Object.entries(values)) {
    if (!process.env[key]) process.env[key] = value;
  }
}

export function hasE2ECredentials(): boolean {
  loadE2EEnv();
  return Boolean(process.env.E2E_TEST_EMAIL && process.env.E2E_TEST_PASSWORD);
}
