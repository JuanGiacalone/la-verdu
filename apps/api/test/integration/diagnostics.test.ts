import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { registerAuditRoutes } from "../../src/routes/audit.js";

type AuditRow = {
  id: number;
  actor: string;
  action: string;
  entity: string;
  entityId: string | null;
  beforeJson: unknown;
  afterJson: unknown;
  createdAt: Date;
};

function parameterValues(value: unknown, values: unknown[] = []): unknown[] {
  if (!value || typeof value !== "object") return values;
  if ("encoder" in value && "value" in value) {
    values.push((value as { value: unknown }).value);
  }
  if ("queryChunks" in value) {
    for (const chunk of (value as { queryChunks: unknown[] }).queryChunks) {
      parameterValues(chunk, values);
    }
  }
  return values;
}

describe("admin diagnostics and audit routes", () => {
  let app: FastifyInstance;
  let rows: AuditRow[];

  beforeEach(async () => {
    rows = [
      {
        id: 1,
        actor: "application:ai",
        action: "AI_PROCESSING_ERROR",
        entity: "conversation",
        entityId: "conversation-1",
        beforeJson: null,
        afterJson: {
          stage: "message_processing",
          errorName: "Error",
          authorization: "[redacted]",
        },
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: 2,
        actor: "admin-1",
        action: "PRODUCT_UPDATED",
        entity: "product",
        entityId: "product-1",
        beforeJson: { active: true },
        afterJson: { active: false },
        createdAt: new Date("2026-01-02T00:00:00.000Z"),
      },
    ];
    const database = {
      select: () => ({
        from: (table: unknown) => {
          if (table !== schema.auditLog) throw new Error("Unexpected table");
          let filters: unknown[] = [];
          const query = {
            where: (condition: unknown) => {
              filters = parameterValues(condition);
              return query;
            },
            orderBy: () => query,
            limit: async (count: number) =>
              rows
                .filter((row) => filters.every((filter) => Object.values(row).includes(filter)))
                .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
                .slice(0, count),
          };
          return query;
        },
      }),
    } as unknown as Database;
    app = Fastify();
    registerAuditRoutes(app, database);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("filters structured AI events and exposes their redacted details", async () => {
    const response = await app.inject(
      "/admin/audit-log?entity=conversation&action=AI_PROCESSING_ERROR&limit=10",
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(1);
    expect(response.json()[0]).toMatchObject({
      action: "AI_PROCESSING_ERROR",
      entity: "conversation",
      afterJson: {
        stage: "message_processing",
        authorization: "[redacted]",
      },
    });
    expect(response.body).not.toContain("Bearer");
  });

  it("serves the same useful event data through the diagnostics endpoint", async () => {
    const response = await app.inject("/admin/diagnostics?entity=conversation");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(1);
    expect(response.json()[0].afterJson.stage).toBe("message_processing");
  });

  it("preserves the unfiltered newest-first audit list and limit", async () => {
    const response = await app.inject("/admin/audit-log?limit=1");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(1);
    expect(response.json()[0]).toMatchObject({ id: 2, action: "PRODUCT_UPDATED" });
  });
});
