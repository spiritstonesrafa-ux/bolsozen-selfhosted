import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireSharedAccountLock, releaseSharedAccountLock } from "../../e2e/shared-account-lock";

async function getDeadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  const pid = child.pid;
  if (!pid) {
    throw new Error("Failed to obtain child PID");
  }
  await new Promise<void>((resolve, reject) => {
    child.once("exit", () => resolve());
    child.once("error", reject);
  });
  return pid;
}

describe("e2e shared account lock", () => {
  const createdLocks: string[] = [];

  function makeLockPath(): string {
    const lockPath = path.join(os.tmpdir(), `bolsozen-lock-test-${randomUUID()}.lock`);
    createdLocks.push(lockPath);
    return lockPath;
  }

  afterEach(async () => {
    await releaseSharedAccountLock();
    while (createdLocks.length > 0) {
      const target = createdLocks.pop();
      if (target) {
        await unlink(target).catch(() => {});
      }
    }
  });

  it("acquires a lock file with current pid and removes it on release", async () => {
    const lockPath = makeLockPath();
    await acquireSharedAccountLock(lockPath);

    const payload = JSON.parse(await readFile(lockPath, "utf8")) as {
      pid: number;
      acquiredAt: string;
    };
    expect(payload.pid).toBe(process.pid);
    expect(typeof payload.acquiredAt).toBe("string");

    await releaseSharedAccountLock();
    await expect(readFile(lockPath, "utf8")).rejects.toThrow();
  });

  it("rejects double acquisition within the same process", async () => {
    const lockPath = makeLockPath();
    await acquireSharedAccountLock(lockPath);

    await expect(acquireSharedAccountLock(lockPath)).rejects.toThrow(
      "O lock da conta E2E já foi adquirido por esta execução.",
    );
  });

  it("rejects acquisition when another live process holds the lock", async () => {
    const lockPath = makeLockPath();
    const initialContent = JSON.stringify({ pid: process.pid, acquiredAt: "2026-01-01T00:00:00Z" });
    await writeFile(lockPath, initialContent, "utf8");

    await expect(acquireSharedAccountLock(lockPath)).rejects.toThrow(
      "Outra execução E2E já possui a conta compartilhada.",
    );
    expect(await readFile(lockPath, "utf8")).toBe(initialContent);
  });

  it("reclaims and acquires a stale lock held by a dead process", async () => {
    const lockPath = makeLockPath();
    const deadPid = await getDeadPid();
    await writeFile(
      lockPath,
      JSON.stringify({ pid: deadPid, acquiredAt: "2026-01-01T00:00:00Z" }),
      "utf8",
    );

    await acquireSharedAccountLock(lockPath);

    const payload = JSON.parse(await readFile(lockPath, "utf8")) as { pid: number };
    expect(payload.pid).toBe(process.pid);
  });
});
