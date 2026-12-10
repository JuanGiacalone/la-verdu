import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationDeps } from "../../src/conversations/handler.js";
import { handleStaffMessage } from "../../src/conversations/handler.js";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { businessDateInTimezone } from "../../src/products/stock-report.js";
import { previousBusinessDate } from "../../src/scheduler/owner-stock-check.js";
import { expectRow } from "./helpers.js";

const mocks = vi.hoisted(() => ({ transcribe: vi.fn() }));
vi.mock("../../src/audio/transcribe.js", () => ({
  transcribeWhatsAppAudio: mocks.transcribe,
}));

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const PHONE = "+5491100006201";
const TIMEZONE = "America/Argentina/Buenos_Aires";

describe.skipIf(!testDatabaseUrl)("Owner stock-check replies (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let centroId: string;
  let norteId: string;
  let staffId: string;
  let frutillaId: string;
  let verduraId: string;
  let bananaId: string;
  let yesterday: string;
  let today: string;
  let channel: { sendText: ReturnType<typeof vi.fn>; downloadMedia: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    await handle?.close();
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    yesterday = previousBusinessDate(new Date(), TIMEZONE);
    today = businessDateInTimezone(new Date(), TIMEZONE);
    const branches = await handle.db
      .insert(schema.branch)
      .values([
        {
          shortName: "CENTRO",
          fullName: "La Verdu Centro",
          timezone: TIMEZONE,
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
        },
        {
          shortName: "NORTE",
          fullName: "La Verdu Norte",
          timezone: TIMEZONE,
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
        },
      ])
      .returning();
    centroId = expectRow(
      branches.filter((branch) => branch.shortName === "CENTRO"),
      "Centro",
    ).id;
    norteId = expectRow(
      branches.filter((branch) => branch.shortName === "NORTE"),
      "Norte",
    ).id;
    const products = await handle.db
      .insert(schema.product)
      .values([
        { officialName: "Frutilla", unit: "KG" },
        { officialName: "Verdura P/Sopa", unit: "KG" },
        { officialName: "Banana", unit: "KG" },
      ])
      .returning();
    frutillaId = expectRow(
      products.filter((product) => product.officialName === "Frutilla"),
      "Frutilla",
    ).id;
    verduraId = expectRow(
      products.filter((product) => product.officialName === "Verdura P/Sopa"),
      "Verdura P/Sopa",
    ).id;
    bananaId = expectRow(
      products.filter((product) => product.officialName === "Banana"),
      "Banana",
    ).id;
    const owner = expectRow(
      await handle.db
        .insert(schema.staff)
        .values({ phoneE164: PHONE, name: "Owner", role: "OWNER" })
        .returning(),
      "owner",
    );
    staffId = owner.id;
    await handle.db.insert(schema.staffBranch).values({ staffId, branchId: centroId });
    await handle.db.insert(schema.branchProductDay).values([
      {
        branchId: centroId,
        productId: frutillaId,
        businessDate: yesterday,
        availability: "UNAVAILABLE",
      },
      {
        branchId: centroId,
        productId: verduraId,
        businessDate: yesterday,
        availability: "PENDING_CHECK",
      },
      {
        branchId: centroId,
        productId: bananaId,
        businessDate: yesterday,
        availability: "AVAILABLE",
      },
      {
        branchId: centroId,
        productId: frutillaId,
        businessDate: today,
        availability: "PENDING_CHECK",
      },
      {
        branchId: centroId,
        productId: verduraId,
        businessDate: today,
        availability: "PENDING_CHECK",
      },
      {
        branchId: centroId,
        productId: bananaId,
        businessDate: today,
        availability: "AVAILABLE",
      },
    ]);
    channel = {
      sendText: vi.fn(async () => "wamid.outbound"),
      downloadMedia: vi.fn(async () => Buffer.alloc(0)),
    };
    mocks.transcribe.mockReset();
    mocks.transcribe.mockResolvedValue("sí");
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

  async function rowsFor(branchId: string, productIds: string[], businessDate = today) {
    return handle.db
      .select()
      .from(schema.branchProductDay)
      .where(
        and(
          eq(schema.branchProductDay.branchId, branchId),
          eq(schema.branchProductDay.businessDate, businessDate),
          inArray(schema.branchProductDay.productId, productIds),
        ),
      );
  }

  it.each([
    { answer: "sí", expected: "AVAILABLE" as const },
    { answer: "no", expected: "UNAVAILABLE" as const },
  ])("applies the $answer reply to yesterday's missing list only", async (testCase) => {
    await handleStaffMessage(deps(), PHONE, "wa-owner-reply", "text", testCase.answer, undefined);

    const missingRows = await rowsFor(centroId, [frutillaId, verduraId]);
    expect(missingRows).toHaveLength(2);
    expect(missingRows.every((row) => row.availability === testCase.expected)).toBe(true);
    const banana = await rowsFor(centroId, [bananaId]);
    expect(banana[0]?.availability).toBe("AVAILABLE");
    const audits = await handle.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "APPLY_CHANGE_SET"));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.afterJson).toMatchObject({
      branchId: centroId,
      businessDate: today,
      source: "text",
    });
    const historicalRows = await rowsFor(centroId, [frutillaId, verduraId], yesterday);
    expect(historicalRows.map((row) => row.availability).sort()).toEqual([
      "PENDING_CHECK",
      "UNAVAILABLE",
    ]);
    expect(JSON.stringify(audits)).not.toContain(PHONE);
    expect(JSON.stringify(audits)).not.toContain(testCase.answer);
  });

  it("asks a multi-branch owner for a branch before applying the saved reply", async () => {
    await handle.db.insert(schema.staffBranch).values({ staffId, branchId: norteId });
    await handle.db.insert(schema.branchProductDay).values([
      {
        branchId: norteId,
        productId: frutillaId,
        businessDate: yesterday,
        availability: "UNAVAILABLE",
      },
      {
        branchId: norteId,
        productId: frutillaId,
        businessDate: today,
        availability: "PENDING_CHECK",
      },
    ]);

    await handleStaffMessage(deps(), PHONE, "wa-owner-multi-1", "text", "sí", undefined);

    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(await handle.db.select().from(schema.changeSet)).toHaveLength(0);
    expect((await rowsFor(norteId, [frutillaId]))[0]?.availability).toBe("PENDING_CHECK");

    await handleStaffMessage(deps(), PHONE, "wa-owner-multi-2", "text", "Norte", undefined);

    expect((await rowsFor(norteId, [frutillaId]))[0]?.availability).toBe("AVAILABLE");
    expect((await rowsFor(centroId, [frutillaId]))[0]?.availability).toBe("PENDING_CHECK");
    expect((await rowsFor(centroId, [verduraId]))[0]?.availability).toBe("PENDING_CHECK");
  });

  it("uses the shared audio path and records only audio provenance", async () => {
    await handleStaffMessage(deps(), PHONE, "wa-owner-audio", "audio", undefined, "media-owner");

    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    expect(
      (await rowsFor(centroId, [frutillaId, verduraId])).every(
        (row) => row.availability === "AVAILABLE",
      ),
    ).toBe(true);
    const audits = await handle.db.select().from(schema.auditLog);
    expect(JSON.stringify(audits)).toContain('"source":"audio"');
    expect(JSON.stringify(audits)).not.toContain(PHONE);
    expect(JSON.stringify(audits)).not.toContain("media-owner");
    expect(JSON.stringify(audits)).not.toContain("wa-owner-audio");
  });
});
