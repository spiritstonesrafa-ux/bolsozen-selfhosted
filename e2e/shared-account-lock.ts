import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import path from "node:path";

const lockPath = path.join(os.tmpdir(), "bolsozen-e2e-shared-account.lock");
let holder: ChildProcessWithoutNullStreams | null = null;

export async function acquireSharedAccountLock(): Promise<void> {
  if (holder) throw new Error("O lock da conta E2E já foi adquirido por esta execução.");

  const child = spawn(
    "flock",
    ["--nonblock", lockPath, "sh", "-c", "printf 'acquired\\n'; cat >/dev/null"],
    { stdio: "pipe" },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  await new Promise<void>((resolve, reject) => {
    const onExit = (code: number | null) => {
      reject(
        new Error(
          code === 1
            ? "Outra execução E2E já possui a conta compartilhada."
            : `Falha ao adquirir lock E2E (code=${code}, stderr=${stderr.trim() || "none"}).`,
        ),
      );
    };
    child.once("exit", onExit);
    child.stdout.setEncoding("utf8");
    child.stdout.once("data", (chunk: string) => {
      if (!chunk.includes("acquired")) return;
      child.off("exit", onExit);
      holder = child;
      resolve();
    });
    child.once("error", reject);
  });
}

export async function releaseSharedAccountLock(): Promise<void> {
  const child = holder;
  holder = null;
  if (!child || child.exitCode !== null) return;

  child.stdin.end();
  await new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(() => {
      child.kill("SIGTERM");
      resolve();
    }, 2_000).unref();
  });
}
