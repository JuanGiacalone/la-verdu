import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { runStartOfDay } from "../../src/scheduler/start-of-day.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("Start of day (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
  });

  afterAll(async () => {
    await handle?.close();
  });

  it("uses the descriptive branch name and still transitions availability", async () => {
    const branch = expectRow(
      await handle.db
        .insert(schema.branch)
        .values({
          shortName: "CENTRO",
          fullName: "La Verdu - Sucursal Centro",
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
        })
        .returning(),
      "branch",
    );
    const staff = expectRow(
      await handle.db
        .insert(schema.staff)
        .values({
          phoneE164: "+5491100003001",
          name: "Vendedor Test",
          role: "SELLER",
        })
        .returning(),
      "staff",
    );
    await handle.db.insert(schema.staffBranch).values({ staffId: staff.id, branchId: branch.id });
    const product = expectRow(
      await handle.db
        .insert(schema.product)
        .values({ officialName: "Tomate perita", unit: "KG" })
        .returning(),
      "product",
    );
    const today = new Date().toISOString().split("T")[0] ?? "";
    const yesterdayDate = new Date(today);
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = yesterdayDate.toISOString().split("T")[0] ?? "";
    await handle.db.insert(schema.branchProductDay).values({
      branchId: branch.id,
      productId: product.id,
      businessDate: yesterday,
      availability: "UNAVAILABLE",
    });
    const channel = {
      sendTemplate: vi.fn(async () => undefined),
    };

    await runStartOfDay(
      {
        database: handle.db,
        channel: channel as unknown as Parameters<typeof runStartOfDay>[0]["channel"],
        templateName: "inicio_jornada",
        language: "es_AR",
      },
      branch.id,
    );

    expect(channel.sendTemplate).toHaveBeenCalledWith(staff.phoneE164, "inicio_jornada", "es_AR", [
      { type: "text", text: "La Verdu - Sucursal Centro" },
    ]);
    expect(channel.sendTemplate).not.toHaveBeenCalledWith(
      staff.phoneE164,
      "inicio_jornada",
      "es_AR",
      [{ type: "text", text: "CENTRO" }],
    );
    const availability = await handle.db
      .select()
      .from(schema.branchProductDay)
      .where(
        and(
          eq(schema.branchProductDay.branchId, branch.id),
          eq(schema.branchProductDay.productId, product.id),
          eq(schema.branchProductDay.businessDate, today),
        ),
      );
    expect(expectRow(availability, "today availability").availability).toBe("PENDING_CHECK");
  });
});
