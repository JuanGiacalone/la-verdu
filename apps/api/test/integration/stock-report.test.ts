import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationDeps } from "../../src/conversations/handler.js";
import { handleStaffMessage } from "../../src/conversations/handler.js";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const PHONE = "+5491100006101";
const RAW_REPORT = "no hay mas frutilla";

describe.skipIf(!testDatabaseUrl)("Staff stock reports (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let branchId: string;
  let staffId: string;
  let frutillaId: string;
  let bandejaId: string;
  let verduraId: string;
  let inactiveId: string;
  let channel: { sendText: ReturnType<typeof vi.fn>; downloadMedia: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    await handle?.close();
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    const database = handle.db;
    const branch = expectRow(
      await database
        .insert(schema.branch)
        .values({
          shortName: "CENTRO",
          fullName: "La Verdu Centro",
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
        })
        .returning(),
      "branch",
    );
    branchId = branch.id;
    const products = await database
      .insert(schema.product)
      .values([
        { officialName: "Frutilla", unit: "KG" },
        { officialName: "Bandeja de Frutilla", unit: "UNIT" },
        { officialName: "Verdura P/Sopa", unit: "KG" },
        { officialName: "Producto inactivo", unit: "KG", active: false },
      ])
      .returning();
    frutillaId = expectRow(
      products.filter((product) => product.officialName === "Frutilla"),
      "Frutilla",
    ).id;
    bandejaId = expectRow(
      products.filter((product) => product.officialName === "Bandeja de Frutilla"),
      "Bandeja de Frutilla",
    ).id;
    verduraId = expectRow(
      products.filter((product) => product.officialName === "Verdura P/Sopa"),
      "Verdura P/Sopa",
    ).id;
    inactiveId = expectRow(
      products.filter((product) => product.officialName === "Producto inactivo"),
      "inactive product",
    ).id;
    const staff = expectRow(
      await database
        .insert(schema.staff)
        .values({ phoneE164: PHONE, name: "Seller", role: "SELLER" })
        .returning(),
      "staff",
    );
    staffId = staff.id;
    await database.insert(schema.staffBranch).values({ staffId, branchId });
    channel = {
      sendText: vi.fn(async () => "wamid.outbound"),
      downloadMedia: vi.fn(async () => Buffer.alloc(0)),
    };
  });

  afterAll(async () => {
    await handle?.close();
  });

  function deps(): ConversationDeps {
    return {
      database: handle.db,
      channel: channel as unknown as ConversationDeps["channel"],
      stt: { transcribe: vi.fn() },
      llmBaseUrl: "http://llm.test",
      llmApiKey: "secret",
      llmModel: "gemini-test",
    };
  }

  async function send(text: string, id: string) {
    await handleStaffMessage(deps(), PHONE, id, "text", text, undefined);
  }

  it("confirms the complete report and overrides same-day PENDING_CHECK with one row per product", async () => {
    const businessDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    await handle.db.insert(schema.branchProductDay).values([
      {
        branchId,
        productId: frutillaId,
        businessDate,
        availability: "PENDING_CHECK",
      },
      {
        branchId,
        productId: verduraId,
        businessDate,
        availability: "PENDING_CHECK",
      },
    ]);

    await send(RAW_REPORT, "wa-stock-report-1");

    const echo = String(channel.sendText.mock.calls[0]?.[1] ?? "");
    expect(echo).toContain("Frutilla: no disponible");
    expect(echo).toContain("Bandeja de Frutilla: disponible");
    expect(echo).toContain("Verdura P/Sopa: disponible");
    const before = await handle.db.select().from(schema.branchProductDay);
    expect(before).toHaveLength(2);
    expect(before.every((row) => row.availability === "PENDING_CHECK")).toBe(true);

    await send("sí", "wa-stock-report-2");

    const rows = await handle.db
      .select()
      .from(schema.branchProductDay)
      .where(
        and(
          eq(schema.branchProductDay.branchId, branchId),
          eq(schema.branchProductDay.businessDate, businessDate),
        ),
      );
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.productId === frutillaId)?.availability).toBe("UNAVAILABLE");
    expect(rows.find((row) => row.productId === bandejaId)?.availability).toBe("AVAILABLE");
    expect(rows.find((row) => row.productId === verduraId)?.availability).toBe("AVAILABLE");
    expect(rows.some((row) => row.productId === inactiveId)).toBe(false);

    const audits = await handle.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "APPLY_CHANGE_SET"));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.afterJson).toMatchObject({
      branchId,
      businessDate,
      source: "text",
    });
    const serializedAudit = JSON.stringify(audits);
    expect(serializedAudit).not.toContain(PHONE);
    expect(serializedAudit).not.toContain(RAW_REPORT);
  });

  it("uses product_alias for verdurita and leaves unknown or ambiguous reports unapplied", async () => {
    await handle.db.insert(schema.productAlias).values({
      productId: verduraId,
      textNormalized: "verdurita",
    });

    await send("se acabó la verdurita", "wa-stock-alias-1");
    await send("sí", "wa-stock-alias-2");

    const businessDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
    }).format(new Date());
    const verdura = await handle.db
      .select()
      .from(schema.branchProductDay)
      .where(
        and(
          eq(schema.branchProductDay.productId, verduraId),
          eq(schema.branchProductDay.businessDate, businessDate),
        ),
      );
    expect(expectRow(verdura, "Verdura availability").availability).toBe("UNAVAILABLE");
    expect(
      expectRow(
        await handle.db
          .select()
          .from(schema.branchProductDay)
          .where(eq(schema.branchProductDay.productId, frutillaId)),
        "Frutilla availability",
      ).availability,
    ).toBe("AVAILABLE");

    await send("no hay producto inexistente", "wa-stock-unknown");
    await send("no hay fruti", "wa-stock-ambiguous");

    const changeSets = await handle.db.select().from(schema.changeSet);
    expect(changeSets).toHaveLength(1);
    expect(channel.sendText).toHaveBeenCalledWith(
      PHONE,
      expect.stringContaining("No encontré el producto"),
    );
    expect(channel.sendText).toHaveBeenCalledWith(
      PHONE,
      expect.stringContaining("varios productos"),
    );
  });
});
