import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { findLatestOrder } from "../../src/orders/service.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("Customer follow-up order targeting (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let customerId: string;
  let branchId: string;

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    branchId = expectRow(
      await handle.db
        .insert(schema.branch)
        .values({
          shortName: "CENTRO",
          fullName: "La Verdu - Centro",
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
        })
        .returning(),
      "branch",
    ).id;
    customerId = expectRow(
      await handle.db
        .insert(schema.customer)
        .values({
          phoneE164: "+5491100002199",
          name: "Cliente Follow-up",
          consentAt: new Date(),
        })
        .returning(),
      "customer",
    ).id;
  });

  afterAll(async () => {
    await handle?.close();
  });

  it("targets the newest confirmed order rather than the oldest", async () => {
    const orders = await handle.db
      .insert(schema.order)
      .values([
        {
          customerId,
          preferredBranchId: branchId,
          fulfillingBranchId: branchId,
          fulfillment: "DELIVERY",
          status: "CONFIRMED",
          source: "CUSTOMER",
          confirmedAt: new Date("2026-01-01T12:00:00Z"),
        },
        {
          customerId,
          preferredBranchId: branchId,
          fulfillingBranchId: branchId,
          fulfillment: "DELIVERY",
          status: "CONFIRMED",
          source: "CUSTOMER",
          confirmedAt: new Date("2026-01-03T12:00:00Z"),
        },
        {
          customerId,
          preferredBranchId: branchId,
          fulfillingBranchId: branchId,
          fulfillment: "DELIVERY",
          status: "CONFIRMED",
          source: "CUSTOMER",
          confirmedAt: new Date("2026-01-02T12:00:00Z"),
        },
      ])
      .returning();
    const newest = expectRow(
      orders.filter((order) => order.confirmedAt?.toISOString() === "2026-01-03T12:00:00.000Z"),
      "newest order",
    );

    expect(await findLatestOrder(handle.db, customerId)).toBe(newest.id);
  });
});
