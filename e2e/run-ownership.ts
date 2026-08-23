import { randomUUID } from "node:crypto";

export type OwnedResource = {
  runId: string;
  table: string;
  id: string;
  userId: string;
  createdAt: string;
  cleanup: "pending" | "removed";
};

export class RunOwnership {
  readonly runId = randomUUID();
  private readonly resources: OwnedResource[] = [];

  record(table: string, id: string, userId: string): OwnedResource {
    if (!table || !id || !userId) throw new Error("Recurso E2E sem ownership completo.");
    const resource: OwnedResource = {
      runId: this.runId,
      table,
      id,
      userId,
      createdAt: new Date().toISOString(),
      cleanup: "pending",
    };
    this.resources.push(resource);
    return resource;
  }

  pending(): readonly OwnedResource[] {
    return this.resources.filter((resource) => resource.cleanup === "pending");
  }

  markRemoved(runId: string, table: string, id: string, userId: string): void {
    const resource = this.resources.find(
      (item) =>
        item.runId === runId && item.table === table && item.id === id && item.userId === userId,
    );
    if (!resource) throw new Error("Cleanup E2E rejeitado: ID não pertence ao run atual.");
    resource.cleanup = "removed";
  }
}
