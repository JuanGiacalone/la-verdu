import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationDeps } from "../../src/conversations/handler.js";
import { handleStaffMessage } from "../../src/conversations/handler.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { parseStockReport } from "../../src/products/stock-report.js";

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  proposeChanges: vi.fn(),
  applyChanges: vi.fn(),
  rejectChanges: vi.fn(),
  listMissingProducts: vi.fn(),
}));

vi.mock("../../src/audio/transcribe.js", () => ({
  transcribeWhatsAppAudio: mocks.transcribe,
}));
vi.mock("../../src/availability/service.js", () => ({
  proposeChanges: mocks.proposeChanges,
  applyChanges: mocks.applyChanges,
  rejectChanges: mocks.rejectChanges,
}));
vi.mock("../../src/scheduler/owner-stock-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/scheduler/owner-stock-check.js")>()),
  createOwnerStockCheckStore: () => ({ listMissingProducts: mocks.listMissingProducts }),
}));

const NOW = new Date("2026-01-02T12:00:00.000Z");
const PHONE = "+5491100006001";
const CENTRO = {
  id: "branch-centro",
  shortName: "CENTRO",
  fullName: "La Verdu Centro",
  timezone: "America/Argentina/Buenos_Aires",
  active: true,
};
const NORTE = {
  id: "branch-norte",
  shortName: "NORTE",
  fullName: "La Verdu Norte",
  timezone: "America/Argentina/Buenos_Aires",
  active: true,
};
const FRUTILLA = { id: "product-frutilla", officialName: "Frutilla", active: true };
const VERDURA = { id: "product-verdura", officialName: "Verdura P/Sopa", active: true };
const BANANA = { id: "product-banana", officialName: "Banana", active: true };

interface FixtureOptions {
  role?: "OWNER" | "SELLER";
  branches?: Array<typeof CENTRO>;
  assignments?: string[];
  products?: Array<typeof FRUTILLA>;
  aliases?: Array<{ productId: string; textNormalized: string }>;
  contextJson?: Record<string, unknown>;
}

function fixture(options: FixtureOptions = {}) {
  const branches = options.branches ?? [CENTRO];
  const products = options.products ?? [FRUTILLA, VERDURA, BANANA];
  const staff = {
    id: "staff-1",
    phoneE164: PHONE,
    name: "Staff Test",
    role: options.role ?? "SELLER",
    active: true,
  };
  const conversation = {
    id: "conversation-1",
    phoneE164: PHONE,
    actorType: "STAFF",
    contextJson: options.contextJson ?? {},
  };
  const assignments = (options.assignments ?? [CENTRO.id]).map((branchId) => ({
    staffId: staff.id,
    branchId,
  }));

  const database = {
    select: () => ({
      from: (table: object) => {
        const rows = () => {
          if (table === schema.staff) return [staff];
          if (table === schema.staffBranch) return assignments;
          if (table === schema.branch) return branches;
          if (table === schema.conversation) return [conversation];
          if (table === schema.product) return products.filter((product) => product.active);
          if (table === schema.productAlias) return options.aliases ?? [];
          return [];
        };
        const where = () => {
          const execute = async () => rows();
          return Object.assign(execute(), { limit: async () => rows() });
        };
        return Object.assign(Promise.resolve(rows()), {
          where,
          limit: async () => rows(),
        });
      },
    }),
    update: (table: object) => ({
      set: (values: { contextJson?: Record<string, unknown> }) => ({
        where: async () => {
          if (table === schema.conversation && values.contextJson) {
            conversation.contextJson = values.contextJson;
          }
          return [];
        },
      }),
    }),
    insert: () => ({
      values: () => ({ returning: async () => [conversation] }),
    }),
  } as unknown as Database;

  const channel = {
    sendText: vi.fn(async () => "wamid.outbound"),
    downloadMedia: vi.fn(async () => Buffer.from("must-not-be-downloaded-here")),
  };
  const deps: ConversationDeps = {
    database,
    channel: channel as unknown as ConversationDeps["channel"],
    stt: { transcribe: vi.fn() },
    llmBaseUrl: "http://llm.test",
    llmApiKey: "secret-key",
    llmModel: "gemini-test",
  };
  return { deps, channel, conversation };
}

async function handleText(deps: ConversationDeps, text: string, waMessageId = "wa-text-1") {
  await handleStaffMessage(deps, PHONE, waMessageId, "text", text, undefined);
}

function proposedChanges() {
  return mocks.proposeChanges.mock.calls[0]?.[3] as Array<{
    productId: string;
    type: string;
    availability?: string;
  }>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.transcribe.mockResolvedValue("no hay mas frutilla");
  mocks.proposeChanges.mockResolvedValue("change-set-1");
  mocks.applyChanges.mockResolvedValue({ branchId: CENTRO.id, affectedProductIds: [] });
  mocks.rejectChanges.mockResolvedValue(undefined);
  mocks.listMissingProducts.mockResolvedValue(["Frutilla", "Verdura P/Sopa"]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "[]" } }] }),
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("staff stock reports", () => {
  it("echoes the complete text change set and applies it only after explicit sí", async () => {
    const { deps, channel, conversation } = fixture();

    await handleText(deps, "no hay mas frutilla");

    expect(mocks.proposeChanges).toHaveBeenCalledWith(
      deps.database,
      "staff-1",
      CENTRO.id,
      [
        { productId: BANANA.id, type: "availability", availability: "AVAILABLE" },
        { productId: FRUTILLA.id, type: "availability", availability: "UNAVAILABLE" },
        { productId: VERDURA.id, type: "availability", availability: "AVAILABLE" },
      ],
      { businessDate: "2026-01-02", source: "text" },
    );
    expect(mocks.applyChanges).not.toHaveBeenCalled();
    const echo = String((channel.sendText.mock.calls as unknown[][])[0]?.[1] ?? "");
    expect(echo).toContain("Frutilla: no disponible");
    expect(echo).toContain("Verdura P/Sopa: disponible");
    expect(echo).toContain("Banana: disponible");
    expect(echo).toContain("Respondé sí o no");

    await handleText(deps, "sí", "wa-text-2");

    expect(mocks.applyChanges).toHaveBeenCalledWith(deps.database, "change-set-1");
    expect(conversation.contextJson).toEqual({});
  });

  it("does not treat ok as the explicit stock-report confirmation", async () => {
    const { deps } = fixture();
    await handleText(deps, "no hay mas frutilla");

    await handleText(deps, "ok", "wa-text-2");

    expect(mocks.applyChanges).not.toHaveBeenCalled();
    expect(mocks.rejectChanges).not.toHaveBeenCalled();
    expect(deps.channel.sendText).toHaveBeenLastCalledWith(
      PHONE,
      "Para aplicar el reporte, respondé sí o no.",
    );
  });

  it("uses the shared Gemini helper once and sends audio down the same intent path", async () => {
    const { deps, channel } = fixture();

    await handleStaffMessage(deps, PHONE, "wa-audio-1", "audio", undefined, "media-1");

    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    expect(mocks.transcribe).toHaveBeenCalledWith(deps, {
      waMessageId: "wa-audio-1",
      mediaId: "media-1",
    });
    expect(channel.downloadMedia).not.toHaveBeenCalled();
    expect(mocks.proposeChanges).toHaveBeenCalledWith(
      deps.database,
      "staff-1",
      CENTRO.id,
      expect.any(Array),
      { businessDate: "2026-01-02", source: "audio" },
    );
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it.each(["no hay más frutilla", "se acabó la frutilla", "sin frutilla"])(
    "recognizes the natural absence variant %s",
    async (message) => {
      const { deps } = fixture();

      await handleText(deps, message);

      expect(proposedChanges().find((change) => change.productId === FRUTILLA.id)).toEqual({
        productId: FRUTILLA.id,
        type: "availability",
        availability: "UNAVAILABLE",
      });
    },
  );

  it("resolves verdurita through product_alias to Verdura P/Sopa", async () => {
    const { deps } = fixture({
      aliases: [{ productId: VERDURA.id, textNormalized: "verdurita" }],
    });

    await handleText(deps, "no hay verdurita");

    expect(proposedChanges().find((change) => change.productId === VERDURA.id)?.availability).toBe(
      "UNAVAILABLE",
    );
    expect(proposedChanges().find((change) => change.productId === FRUTILLA.id)?.availability).toBe(
      "AVAILABLE",
    );
  });

  it("asks for clarification for unknown and multi-product names without proposing changes", async () => {
    const unknown = fixture();
    await handleText(unknown.deps, "no hay producto inexistente");
    expect(mocks.proposeChanges).not.toHaveBeenCalled();
    expect(unknown.channel.sendText).toHaveBeenCalledWith(
      PHONE,
      expect.stringContaining("No encontré el producto"),
    );

    const ambiguous = fixture({
      products: [
        FRUTILLA,
        { id: "product-bandeja", officialName: "Bandeja de Frutilla", active: true },
      ],
      aliases: [{ productId: "product-bandeja", textNormalized: "frutilla" }],
    });
    await handleText(ambiguous.deps, "no hay frutilla");

    expect(mocks.proposeChanges).not.toHaveBeenCalled();
    expect(ambiguous.channel.sendText).toHaveBeenCalledWith(
      PHONE,
      expect.stringContaining("varios productos"),
    );
  });

  it("uses the seller branch and makes a multi-branch owner name one", async () => {
    const seller = fixture();
    await handleText(seller.deps, "no hay frutilla");
    expect(mocks.proposeChanges.mock.calls[0]?.[2]).toBe(CENTRO.id);

    vi.clearAllMocks();
    mocks.proposeChanges.mockResolvedValue("change-set-1");
    const owner = fixture({
      role: "OWNER",
      branches: [CENTRO, NORTE],
      assignments: [CENTRO.id, NORTE.id],
    });
    await handleText(owner.deps, "no hay frutilla");

    expect(mocks.proposeChanges).not.toHaveBeenCalled();
    expect(owner.channel.sendText).toHaveBeenCalledWith(
      PHONE,
      expect.stringContaining("¿Para qué sucursal"),
    );

    await handleText(owner.deps, "Norte", "wa-text-2");
    expect(mocks.proposeChanges).toHaveBeenCalledWith(
      owner.deps.database,
      "staff-1",
      NORTE.id,
      expect.any(Array),
      { businessDate: "2026-01-02", source: "text" },
    );
  });

  it("preserves the existing price parser for messages that are not stock reports", async () => {
    const { deps } = fixture();
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify([
                { productName: "Frutilla", type: "price", amount: 2400, unit: "KG" },
              ]),
            },
          },
        ],
      }),
    } as Response);

    await handleText(deps, "frutilla a 2400");

    expect(mocks.proposeChanges).toHaveBeenCalledWith(deps.database, "staff-1", CENTRO.id, [
      { productId: FRUTILLA.id, type: "price", priceAmount: 2400, priceUnit: "KG" },
    ]);
  });
});

describe("owner stock-check replies", () => {
  it("derives yesterday's missing products and marks them AVAILABLE on sí", async () => {
    const { deps, channel } = fixture({ role: "OWNER" });

    await handleText(deps, "sí");

    expect(mocks.listMissingProducts).toHaveBeenCalledWith(CENTRO.id, "2026-01-01");
    expect(mocks.proposeChanges).toHaveBeenCalledWith(
      deps.database,
      "staff-1",
      CENTRO.id,
      [
        { productId: FRUTILLA.id, type: "availability", availability: "AVAILABLE" },
        { productId: VERDURA.id, type: "availability", availability: "AVAILABLE" },
      ],
      { businessDate: "2026-01-02", source: "text" },
    );
    expect(mocks.applyChanges).toHaveBeenCalledWith(deps.database, "change-set-1");
    const reply = String((channel.sendText.mock.calls as unknown[][])[0]?.[1] ?? "");
    expect(reply).toContain("Frutilla");
    expect(reply).toContain("Verdura P/Sopa");
    expect(reply).toContain("disponibles");
  });

  it("keeps every yesterday-missing product UNAVAILABLE on no", async () => {
    const { deps } = fixture({ role: "OWNER" });

    await handleText(deps, "no");

    expect(proposedChanges()).toEqual([
      { productId: FRUTILLA.id, type: "availability", availability: "UNAVAILABLE" },
      { productId: VERDURA.id, type: "availability", availability: "UNAVAILABLE" },
    ]);
    expect(mocks.proposeChanges.mock.calls[0]?.[4]).toEqual({
      businessDate: "2026-01-02",
      source: "text",
    });
    expect(mocks.applyChanges).toHaveBeenCalledTimes(1);
  });

  it("asks a multi-branch owner which branch before applying the saved reply", async () => {
    const { deps, channel } = fixture({
      role: "OWNER",
      branches: [CENTRO, NORTE],
      assignments: [CENTRO.id, NORTE.id],
    });
    mocks.applyChanges.mockResolvedValue({ branchId: NORTE.id, affectedProductIds: [] });

    await handleText(deps, "sí");
    expect(mocks.proposeChanges).not.toHaveBeenCalled();
    expect(channel.sendText).toHaveBeenCalledWith(
      PHONE,
      expect.stringContaining("¿Para qué sucursal"),
    );

    await handleText(deps, "Norte", "wa-text-2");
    expect(mocks.listMissingProducts).toHaveBeenCalledWith(NORTE.id, "2026-01-01");
    expect(mocks.proposeChanges.mock.calls[0]?.[2]).toBe(NORTE.id);
    expect(mocks.proposeChanges.mock.calls[0]?.[4]).toEqual({
      businessDate: "2026-01-02",
      source: "text",
    });
    expect(mocks.applyChanges).toHaveBeenCalledTimes(1);
  });

  it("records audio provenance for an owner audio reply without logging its transcript", async () => {
    const { deps } = fixture({ role: "OWNER" });
    mocks.transcribe.mockResolvedValue("sí");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await handleStaffMessage(deps, PHONE, "wa-audio-owner", "audio", undefined, "media-owner");

    expect(mocks.proposeChanges.mock.calls[0]?.[4]).toEqual({
      businessDate: "2026-01-02",
      source: "audio",
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("sí");
    error.mockRestore();
  });
});

describe("stock report price phrasing", () => {
  it("leaves 'esta 2400' priced phrases to the price parser", () => {
    const result = parseStockReport(
      "hoy no hay banana y el tomate perita esta 2400 el kilo",
      [
        { id: "banana", officialName: "Banana" },
        { id: "tomate", officialName: "Tomate perita" },
      ],
      [],
    );

    expect(result).toEqual({ kind: "not_stock_report" });
  });
});
