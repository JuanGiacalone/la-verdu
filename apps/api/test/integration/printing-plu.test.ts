import { renderPrintJob } from "@la-verdu/print-render";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { buildPrintJobData } from "../../src/printing/build-job-data.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("product PLU in print jobs (integration)", () => {
  if (!testDatabaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for integration tests");
  }
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let orderId: string;

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    const db = handle.db;

    const branch = expectRow(
      await db
        .insert(schema.branch)
        .values({
          shortName: "TEST",
          fullName: "Sucursal Test",
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
        })
        .returning(),
      "branch",
    );
    const customer = expectRow(
      await db
        .insert(schema.customer)
        .values({ phoneE164: "+5491100000915", name: "Cliente PLU" })
        .returning(),
      "customer",
    );
    const product = expectRow(
      await db
        .insert(schema.product)
        .values({ officialName: "Bolsa Leña", plu: "915", unit: "UNIT" })
        .returning(),
      "product",
    );
    const order = expectRow(
      await db
        .insert(schema.order)
        .values({
          customerId: customer.id,
          preferredBranchId: branch.id,
          fulfillingBranchId: branch.id,
          fulfillment: "PICKUP",
          source: "CUSTOMER",
          confirmedAt: new Date("2026-11-01T10:32:00"),
        })
        .returning(),
      "order",
    );
    orderId = order.id;
    await db.insert(schema.orderItem).values({
      orderId,
      productId: product.id,
      quantity: "1",
      unit: "UNIT",
    });
  });

  afterAll(async () => {
    await handle?.close();
  });

  it("carries the persisted PLU into print data and exact rendered output", async () => {
    const data = await buildPrintJobData(handle.db, orderId, "NEW", 1);

    expect(data.items).toEqual([
      { quantity: 1, unit: "UNIT", productName: "Bolsa Leña", plu: "915" },
    ]);
    const rendered = renderPrintJob(data);
    const expectedLine = `${"1 u".padEnd(12)}PLU 915 - Bolsa Lena`;
    expect(rendered.preview.split("\n")).toContain(expectedLine);
    expect(new TextDecoder("iso-8859-1").decode(rendered.bytes)).toContain(`${expectedLine}\n`);
  });
});
