import { unlinkSync } from "node:fs";
import { open, readFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_LOCK_PATH = path.join(os.tmpdir(), "bolsozen-e2e-shared-account.lock");
let heldLockPath: string | null = null;

function exitCleanup(): void {
  if (!heldLockPath) return;
  try {
    unlinkSync(heldLockPath);
  } catch {
    // Best-effort cleanup when process exits unexpectedly.
  }
  heldLockPath = null;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return getErrorCode(error) === "EPERM";
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

type LockReadResult =
  { status: "pid"; pid: number } | { status: "missing" } | { status: "unreadable" };

async function readLockHolder(targetPath: string): Promise<LockReadResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const raw = await readFile(targetPath, "utf8");
      if (raw.trim().length > 0) {
        const parsed = JSON.parse(raw) as { pid?: unknown };
        if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid)) {
          return { status: "pid", pid: parsed.pid };
        }
        return { status: "unreadable" };
      }
    } catch (error) {
      if (getErrorCode(error) === "ENOENT") {
        return { status: "missing" };
      }
    }
    if (attempt < 2) {
      await sleep(25);
    }
  }
  return { status: "unreadable" };
}

export async function acquireSharedAccountLock(targetPath = DEFAULT_LOCK_PATH): Promise<void> {
  if (heldLockPath !== null) {
    throw new Error("O lock da conta E2E já foi adquirido por esta execução.");
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(targetPath, "wx");
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }),
          "utf8",
        );
      } finally {
        await handle.close();
      }
      heldLockPath = targetPath;
      process.once("exit", exitCleanup);
      return;
    } catch (error) {
      if (getErrorCode(error) !== "EEXIST") {
        throw error;
      }

      const holder = await readLockHolder(targetPath);
      const isStale = holder.status === "pid" && !isProcessAlive(holder.pid);

      if (attempt === 0 && (isStale || holder.status === "missing")) {
        if (isStale) {
          await unlink(targetPath).catch(() => {});
        }
        continue;
      }

      throw new Error("Outra execução E2E já possui a conta compartilhada.");
    }
  }
}

export async function releaseSharedAccountLock(): Promise<void> {
  const target = heldLockPath;
  heldLockPath = null;
  process.off("exit", exitCleanup);
  if (!target) return;

  await unlink(target).catch((error: unknown) => {
    if (getErrorCode(error) !== "ENOENT") {
      throw error;
    }
  });
}
