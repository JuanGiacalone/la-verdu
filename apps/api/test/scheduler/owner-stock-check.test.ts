import { describe, expect, it, vi } from "vitest";
import {
  buildOwnerStockCheckTemplateComponents,
  buildOwnerStockCheckText,
  isOwnerStockCheckDue,
  type OwnerStockCheckStore,
  ownerStockCheckDedupeKey,
  previousBusinessDate,
  runOwnerStockCheck,
} from "../../src/scheduler/owner-stock-check.js";

const NOW = new Date("2026-01-02T12:00:00.000Z");

function makeStore(overrides: Partial<OwnerStockCheckStore> = {}): OwnerStockCheckStore {
  return {
    listBranches: vi.fn(async () => [
      { id: "branch-1", fullName: "La Verdu Centro", timezone: "America/Argentina/Buenos_Aires" },
      { id: "branch-2", fullName: "La Verdu Norte", timezone: "America/Argentina/Buenos_Aires" },
    ]),
    listMissingProducts: vi.fn(async (branchId: string) =>
      branchId === "branch-1" ? ["Tomate", "Frutilla"] : ["Banana"],
    ),
    listOwners: vi.fn(async (branchId: string) => [
      {
        id: branchId === "branch-1" ? "owner-1" : "owner-2",
        phoneE164: branchId === "branch-1" ? "+5491100000001" : "+5491100000002",
      },
    ]),
    getLastInboundAt: vi.fn(async (phoneE164: string) =>
      phoneE164 === "+5491100000001" ? new Date("2026-01-02T11:30:00.000Z") : null,
    ),
    wasSent: vi.fn(async () => false),
    recordSent: vi.fn(async () => undefined),
    recordFailure: vi.fn(async () => undefined),
    ...overrides,
  };
}

function makeChannel() {
  return {
    sendText: vi.fn(async () => "text-message-id"),
    sendTemplate: vi.fn(async () => "template-message-id"),
  };
}

describe("owner stock check calendar", () => {
  it("uses the branch calendar day rather than UTC and observes the 9am boundary", () => {
    expect(
      previousBusinessDate(new Date("2026-01-02T02:30:00.000Z"), "America/Argentina/Buenos_Aires"),
    ).toBe("2025-12-31");
    expect(previousBusinessDate(NOW, "America/Argentina/Buenos_Aires")).toBe("2026-01-01");
    expect(isOwnerStockCheckDue(NOW, "America/Argentina/Buenos_Aires")).toBe(true);
    expect(
      isOwnerStockCheckDue(new Date("2026-01-02T12:59:00.000Z"), "America/Argentina/Buenos_Aires"),
    ).toBe(true);
    expect(
      isOwnerStockCheckDue(new Date("2026-01-02T13:00:00.000Z"), "America/Argentina/Buenos_Aires"),
    ).toBe(false);
  });

  it("moves back one calendar day across a daylight-saving transition", () => {
    expect(previousBusinessDate(new Date("2026-03-09T13:00:00.000Z"), "America/New_York")).toBe(
      "2026-03-08",
    );
  });
});

describe("owner stock check messages", () => {
  it("lists every missing product and asks whether stock is back", () => {
    const body = buildOwnerStockCheckText("La Verdu Centro", ["Frutilla", "Tomate"]);

    expect(body).toContain("La Verdu Centro");
    expect(body).toContain("Frutilla");
    expect(body).toContain("Tomate");
    expect(body).toContain("¿Ya volvieron");
    expect(body).toContain("sí o no");
    expect(buildOwnerStockCheckTemplateComponents("La Verdu Centro", ["Frutilla"])).toEqual([
      {
        type: "body",
        parameters: [
          { type: "text", text: "La Verdu Centro" },
          { type: "text", text: "Frutilla" },
        ],
      },
    ]);
  });

  it("hashes the complete dedupe key without retaining the owner phone", () => {
    const key = ownerStockCheckDedupeKey("2026-01-01", "branch-1", "+5491100000001");

    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(key).not.toContain("branch-1");
    expect(key).not.toContain("5491100000001");
    expect(key).toBe(ownerStockCheckDedupeKey("2026-01-01", "branch-1", "+5491100000001"));
    expect(key).not.toBe(ownerStockCheckDedupeKey("2026-01-01", "branch-2", "+5491100000001"));
  });
});

describe("runOwnerStockCheck", () => {
  it("sends one branch-specific text or approved-template message per owner", async () => {
    const store = makeStore();
    const channel = makeChannel();

    const result = await runOwnerStockCheck({
      store,
      channel,
      now: NOW,
      templateName: "owner_stock_check",
      language: "es_AR",
    });

    expect(result).toEqual({ branchesChecked: 2, sent: 2, duplicatesSkipped: 0, failed: 0 });
    expect(store.listMissingProducts).toHaveBeenCalledWith("branch-1", "2026-01-01");
    expect(channel.sendText).toHaveBeenCalledTimes(1);
    expect(channel.sendText).toHaveBeenCalledWith(
      "+5491100000001",
      buildOwnerStockCheckText("La Verdu Centro", ["Frutilla", "Tomate"]),
    );
    expect(channel.sendTemplate).toHaveBeenCalledTimes(1);
    expect(channel.sendTemplate).toHaveBeenCalledWith(
      "+5491100000002",
      "owner_stock_check",
      "es_AR",
      buildOwnerStockCheckTemplateComponents("La Verdu Norte", ["Banana"]),
    );
    expect(store.recordSent).toHaveBeenNthCalledWith(1, {
      dedupeKey: ownerStockCheckDedupeKey("2026-01-01", "branch-1", "+5491100000001"),
      businessDate: "2026-01-01",
      branchId: "branch-1",
      ownerStaffId: "owner-1",
      productCount: 2,
      delivery: "text",
    });
    expect(store.recordSent).toHaveBeenNthCalledWith(2, {
      dedupeKey: ownerStockCheckDedupeKey("2026-01-01", "branch-2", "+5491100000002"),
      businessDate: "2026-01-01",
      branchId: "branch-2",
      ownerStaffId: "owner-2",
      productCount: 1,
      delivery: "template",
    });
    expect(store.recordFailure).not.toHaveBeenCalled();
  });

  it("suppresses an already-recorded business date, branch, and owner phone", async () => {
    const store = makeStore({ wasSent: vi.fn(async () => true) });
    const channel = makeChannel();

    const result = await runOwnerStockCheck({
      store,
      channel,
      now: NOW,
      templateName: "owner_stock_check",
    });

    expect(result).toEqual({ branchesChecked: 2, sent: 0, duplicatesSkipped: 2, failed: 0 });
    expect(channel.sendText).not.toHaveBeenCalled();
    expect(channel.sendTemplate).not.toHaveBeenCalled();
    expect(store.recordSent).not.toHaveBeenCalled();
  });

  it("does not leak provider errors, phones, or product names into failure diagnostics", async () => {
    const recordFailure = vi.fn(async () => undefined);
    const store = makeStore({ recordFailure });
    const channel = makeChannel();
    channel.sendText.mockRejectedValueOnce(
      new Error("provider rejected +5491100000001 and Frutilla"),
    );

    const result = await runOwnerStockCheck({
      store,
      channel,
      now: NOW,
      templateName: "owner_stock_check",
    });

    expect(result).toEqual({ branchesChecked: 2, sent: 1, duplicatesSkipped: 0, failed: 1 });
    expect(channel.sendTemplate).toHaveBeenCalledTimes(1);
    expect(store.recordFailure).toHaveBeenCalledWith({
      dedupeKey: ownerStockCheckDedupeKey("2026-01-01", "branch-1", "+5491100000001"),
      businessDate: "2026-01-01",
      branchId: "branch-1",
      ownerStaffId: "owner-1",
      productCount: 2,
      errorName: "Error",
    });
    expect(JSON.stringify(recordFailure.mock.calls)).not.toContain("5491100000001");
    expect(JSON.stringify(recordFailure.mock.calls)).not.toContain("Frutilla");
  });

  it("uses a template at the exact 24-hour boundary (S5)", async () => {
    const store = makeStore({
      listBranches: vi.fn(async () => [
        { id: "branch-1", fullName: "La Verdu Centro", timezone: "America/Argentina/Buenos_Aires" },
      ]),
      listOwners: vi.fn(async () => [{ id: "owner-1", phoneE164: "+5491100000001" }]),
      getLastInboundAt: vi.fn(async () => new Date(NOW.getTime() - 24 * 60 * 60 * 1000)),
    });
    const channel = makeChannel();

    await runOwnerStockCheck({ store, channel, now: NOW, templateName: "owner_stock_check" });

    expect(channel.sendText).not.toHaveBeenCalled();
    expect(channel.sendTemplate).toHaveBeenCalledTimes(1);
  });

  it("suppresses only the matching owner's dedupe key (S5)", async () => {
    const store = makeStore({
      listBranches: vi.fn(async () => [
        { id: "branch-1", fullName: "La Verdu Centro", timezone: "America/Argentina/Buenos_Aires" },
      ]),
      listOwners: vi.fn(async () => [
        { id: "owner-1", phoneE164: "+5491100000001" },
        { id: "owner-2", phoneE164: "+5491100000002" },
      ]),
      wasSent: vi.fn(
        async (key: string) =>
          key === ownerStockCheckDedupeKey("2026-01-01", "branch-1", "+5491100000001"),
      ),
    });
    const channel = makeChannel();

    const result = await runOwnerStockCheck({
      store,
      channel,
      now: NOW,
      templateName: "owner_stock_check",
    });

    expect(result).toEqual({ branchesChecked: 1, sent: 1, duplicatesSkipped: 1, failed: 0 });
    expect(channel.sendTemplate).toHaveBeenCalledTimes(1);
    expect(channel.sendTemplate).toHaveBeenCalledWith(
      "+5491100000002",
      "owner_stock_check",
      "es_AR",
      expect.anything(),
    );
  });
});
