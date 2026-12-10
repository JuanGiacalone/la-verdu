import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client.js";
import { registerBranchRoutes } from "../../src/routes/branches.js";

describe("admin printer defaults", () => {
  let app: ReturnType<typeof Fastify> | null = null;

  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("clears a branch override with null and rejects an invalid target", async () => {
    const updates: Record<string, unknown>[] = [];
    const database = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          return { where: () => ({ returning: async () => [{ id: "branch-1", ...values }] }) };
        },
      }),
    } as unknown as Database;
    app = Fastify();
    registerBranchRoutes(app, database, {
      printerAddress: "tcp://127.0.0.1:9100",
      printerPort: 9100,
    });
    await app.ready();

    const cleared = await app.inject({
      method: "PUT",
      url: "/admin/branches/branch-1",
      payload: { printerAddress: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(updates[0]).toMatchObject({ printerAddress: null });

    const invalid = await app.inject({
      method: "PUT",
      url: "/admin/branches/branch-1",
      payload: { printerAddress: "http://host:9100" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(updates).toHaveLength(1);
  });

  it("normalizes a host and port into one stored target", async () => {
    const updates: Record<string, unknown>[] = [];
    const database = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          return { where: () => ({ returning: async () => [{ id: "branch-1", ...values }] }) };
        },
      }),
    } as unknown as Database;
    app = Fastify();
    registerBranchRoutes(app, database, {
      printerAddress: "tcp://127.0.0.1:9100",
      printerPort: 9100,
    });
    await app.ready();

    const response = await app.inject({
      method: "PUT",
      url: "/admin/branches/branch-1",
      payload: { printerAddress: "printer-sim", printerPort: 9101 },
    });
    expect(response.statusCode).toBe(200);
    expect(updates[0]).toMatchObject({ printerAddress: "tcp://printer-sim:9101" });
  });

  it("exposes the main app env values without secrets", async () => {
    app = Fastify();
    registerBranchRoutes(app, {} as Database, {
      printerAddress: "tcp://printer-sim:9101",
      printerPort: 9101,
    });
    await app.ready();

    const response = await app.inject({ method: "GET", url: "/admin/printer-defaults" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      printerAddress: "tcp://printer-sim:9101",
      printerPort: 9101,
    });
  });
});
