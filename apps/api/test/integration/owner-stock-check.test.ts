import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import {
  createOwnerStockCheckStore,
  OWNER_STOCK_CHECK_ACTION,
  runOwnerStockCheck,
} from "../../src/scheduler/owner-stock-check.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-01-02T12:00:00.000Z");

async function insertBranch(database: ReturnType<typeof createDatabase>["db"], shortName: string) {
  return expectRow(
    await database
      .insert(schema.branch)
      .values({
        shortName,
        fullName: `La Verdu ${shortName}`,
        timezone: "America/Argentina/Buenos_Aires",
        opensAt: "08:00",
        closesAt: "20:00",
        dayStartAt: "08:00",
      })
      .returning(),
    "branch",
  );
}

async function insertProduct(
  database: ReturnType<typeof createDatabase>["db"],
  officialName: string,
  active = true,
) {
  return expectRow(
    await database.insert(schema.product).values({ officialName, unit: "KG", active }).returning(),
    "product",
  );
}

describe.skipIf(!testDatabaseUrl)("Owner stock check (integration)", () => {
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

  it("queries yesterday's missing stock, sends to active owners only, and dedupes in audit", async () => {
    const database = handle.db;
    const centro = await insertBranch(database, "CENTRO");
    const norte = await insertBranch(database, "NORTE");
    const frutilla = await insertProduct(database, "Frutilla");
    const tomate = await insertProduct(database, "Tomate");
    const pending = await insertProduct(database, "Verdura P/Sopa");
    const available = await insertProduct(database, "Lechuga");
    const old = await insertProduct(database, "Banana");
    const inactive = await insertProduct(database, "Producto inactivo", false);

    const owner = expectRow(
      await database
        .insert(schema.staff)
        .values({ phoneE164: "+5491100005001", name: "Owner Centro", role: "OWNER" })
        .returning(),
      "owner",
    );
    const otherOwner = expectRow(
      await database
        .insert(schema.staff)
        .values({ phoneE164: "+5491100005002", name: "Owner Norte", role: "OWNER" })
        .returning(),
      "other owner",
    );
    const seller = expectRow(
      await database
        .insert(schema.staff)
        .values({ phoneE164: "+5491100005003", name: "Seller", role: "SELLER" })
        .returning(),
      "seller",
    );
    const inactiveOwner = expectRow(
      await database
        .insert(schema.staff)
        .values({
          phoneE164: "+5491100005004",
          name: "Inactive owner",
          role: "OWNER",
          active: false,
        })
        .returning(),
      "inactive owner",
    );
    await database.insert(schema.staffBranch).values([
      { staffId: owner.id, branchId: centro.id },
      { staffId: seller.id, branchId: centro.id },
      { staffId: inactiveOwner.id, branchId: centro.id },
      { staffId: otherOwner.id, branchId: norte.id },
    ]);

    await database.insert(schema.branchProductDay).values([
      {
        branchId: centro.id,
        productId: frutilla.id,
        businessDate: "2026-01-01",
        availability: "UNAVAILABLE",
      },
      {
        branchId: centro.id,
        productId: tomate.id,
        businessDate: "2026-01-01",
        availability: "UNAVAILABLE",
      },
      {
        branchId: centro.id,
        productId: pending.id,
        businessDate: "2026-01-01",
        availability: "PENDING_CHECK",
      },
      {
        branchId: centro.id,
        productId: available.id,
        businessDate: "2026-01-01",
        availability: "AVAILABLE",
      },
      {
        branchId: centro.id,
        productId: old.id,
        businessDate: "2025-12-31",
        availability: "UNAVAILABLE",
      },
      {
        branchId: centro.id,
        productId: inactive.id,
        businessDate: "2026-01-01",
        availability: "UNAVAILABLE",
      },
      {
        branchId: norte.id,
        productId: old.id,
        businessDate: "2026-01-01",
        availability: "UNAVAILABLE",
      },
    ]);
    await database.insert(schema.conversation).values([
      {
        phoneE164: owner.phoneE164,
        actorType: "STAFF",
        lastInboundAt: new Date("2026-01-02T11:30:00.000Z"),
      },
      {
        phoneE164: otherOwner.phoneE164,
        actorType: "STAFF",
        lastInboundAt: new Date("2026-01-01T11:59:59.000Z"),
      },
    ]);

    const channel = {
      sendText: vi.fn(async (_to: string, _body: string) => "text-message-id"),
      sendTemplate: vi.fn(
        async (_to: string, _templateName: string, _language: string, _components?: unknown[]) =>
          "template-message-id",
      ),
    };
    const store = createOwnerStockCheckStore(database);
    const deps = {
      store,
      channel,
      now: NOW,
      templateName: "owner_stock_check",
      language: "es_AR",
    };

    await expect(runOwnerStockCheck(deps)).resolves.toEqual({
      branchesChecked: 2,
      sent: 2,
      duplicatesSkipped: 0,
      failed: 0,
    });

    expect(channel.sendText).toHaveBeenCalledTimes(1);
    const textBody = channel.sendText.mock.calls[0]?.[1] ?? "";
    expect(channel.sendText).toHaveBeenCalledWith(owner.phoneE164, textBody);
    expect(textBody).toContain("Frutilla");
    expect(textBody).toContain("Tomate");
    expect(textBody).toContain("Verdura P/Sopa");
    expect(textBody).not.toContain("Lechuga");
    expect(textBody).not.toContain("Banana");
    expect(textBody).not.toContain("Producto inactivo");
    expect(channel.sendTemplate).toHaveBeenCalledTimes(1);
    expect(channel.sendTemplate).toHaveBeenCalledWith(
      otherOwner.phoneE164,
      "owner_stock_check",
      "es_AR",
      [
        {
          type: "body",
          parameters: [
            { type: "text", text: "La Verdu NORTE" },
            { type: "text", text: "Banana" },
          ],
        },
      ],
    );
    expect(channel.sendText).not.toHaveBeenCalledWith(seller.phoneE164, expect.anything());
    expect(channel.sendText).not.toHaveBeenCalledWith(inactiveOwner.phoneE164, expect.anything());

    await expect(runOwnerStockCheck(deps)).resolves.toEqual({
      branchesChecked: 2,
      sent: 0,
      duplicatesSkipped: 2,
      failed: 0,
    });
    expect(channel.sendText).toHaveBeenCalledTimes(1);
    expect(channel.sendTemplate).toHaveBeenCalledTimes(1);

    const auditRows = await database
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, OWNER_STOCK_CHECK_ACTION));
    expect(auditRows).toHaveLength(2);
    const serializedAudit = JSON.stringify(auditRows);
    expect(serializedAudit).not.toContain(owner.phoneE164);
    expect(serializedAudit).not.toContain(otherOwner.phoneE164);
    expect(serializedAudit).not.toContain("Frutilla");
    expect(serializedAudit).not.toContain("Tomate");
    expect(serializedAudit).not.toContain("Verdura P/Sopa");
    expect(serializedAudit).not.toContain("Banana");
  });
});
