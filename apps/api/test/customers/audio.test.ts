import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerDeps } from "../../src/customers/handler.js";
import { handleCustomerMessage } from "../../src/customers/handler.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  parse: vi.fn(),
  mapItems: vi.fn(),
  answerQuery: vi.fn(),
  createDraft: vi.fn(),
  modifyOrder: vi.fn(),
  validateOrder: vi.fn(),
  formatSummary: vi.fn(),
  findLatestOrder: vi.fn(),
}));

vi.mock("../../src/audio/transcribe.js", () => ({
  transcribeWhatsAppAudio: mocks.transcribe,
}));
vi.mock("../../src/orders/parser.js", () => ({
  parseCustomerOrder: mocks.parse,
  mapParsedItemsToProducts: mocks.mapItems,
}));
vi.mock("../../src/customers/queries.js", () => ({ answerCustomerQuery: mocks.answerQuery }));
vi.mock("../../src/orders/service.js", () => ({
  cancelOrder: vi.fn(),
  confirmOrder: vi.fn(),
  createDraftOrder: mocks.createDraft,
  findLatestOrder: mocks.findLatestOrder,
  formatOrderSummary: mocks.formatSummary,
  modifyOrder: mocks.modifyOrder,
  validateOrder: mocks.validateOrder,
}));

const parsedOrder = {
  items: [{ productName: "Pepino", quantity: 2, unit: "UNIT" as const }],
  fulfillment: "PICKUP" as const,
  pickupTime: "18:00",
};

function fixture(contextJson: Record<string, unknown> = {}) {
  const updates: Array<{ table: object; values: unknown }> = [];
  const customer = {
    id: "customer-1",
    phoneE164: "+5491100000002",
    consentAt: new Date("2026-01-01T00:00:00.000Z"),
    preferredBranchId: "branch-1",
    usualFulfillment: "PICKUP" as const,
    addressText: null,
  };
  const conversation = {
    id: "conversation-1",
    phoneE164: customer.phoneE164,
    contextJson,
  };

  const database = {
    select: () => ({
      from: (table: object) => {
        const rows = () => {
          if (table === schema.customer) return [customer];
          if (table === schema.conversation) return [conversation];
          if (table === schema.branch) {
            return [{ id: "branch-1", deliveryEnabled: true, fullName: "Centro" }];
          }
          return [];
        };
        const where = async () => rows();
        return {
          where: () => ({ limit: where }),
          limit: async () => rows(),
          innerJoin: () => ({ where }),
        };
      },
    }),
    update: (table: object) => ({
      set: (values: unknown) => {
        updates.push({ table, values });
        return {
          where: () => {
            const execute = async () => [];
            return Object.assign(execute(), { returning: execute });
          },
        };
      },
    }),
  } as unknown as Database;

  const channel = {
    sendText: vi.fn(async () => "wamid.outbound-1"),
    sendTemplate: vi.fn(async () => "wamid.outbound-template-1"),
    downloadMedia: vi.fn(async () => Buffer.from("audio")),
  };
  const deps: CustomerDeps = {
    database,
    channel,
    stt: { transcribe: vi.fn() },
    llmBaseUrl: "http://llm.test",
    llmApiKey: "secret-key",
    llmModel: "gemini-test",
    llmThinkingLevel: "high",
  };
  return { deps, database, channel, updates };
}

async function handleAudio(deps: CustomerDeps) {
  await handleCustomerMessage(deps, "+5491100000002", "wa-audio-1", "audio", undefined, "media-1");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transcribe.mockResolvedValue("dos pepinos para retirar a las 18");
  mocks.parse.mockResolvedValue(parsedOrder);
  mocks.mapItems.mockResolvedValue([
    { productId: "product-1", productName: "Pepino", quantity: 2, unit: "UNIT" },
  ]);
  mocks.answerQuery.mockResolvedValue(null);
  mocks.createDraft.mockResolvedValue("order-new");
  mocks.modifyOrder.mockResolvedValue(undefined);
  mocks.validateOrder.mockResolvedValue({
    valid: true,
    derived: false,
    derivedBranchId: "branch-1",
    errors: [],
    unavailableItems: [],
  });
  mocks.formatSummary.mockResolvedValue("2 Pepino");
});

describe("customer audio orders", () => {
  it("uses the single transcript with the text parser for a new order", async () => {
    const { deps } = fixture();

    await handleAudio(deps);

    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    expect(mocks.transcribe).toHaveBeenCalledWith(deps, {
      waMessageId: "wa-audio-1",
      mediaId: "media-1",
    });
    expect(mocks.parse).toHaveBeenCalledTimes(1);
    expect(mocks.parse).toHaveBeenCalledWith(
      "http://llm.test",
      "secret-key",
      "gemini-test",
      "dos pepinos para retirar a las 18",
      deps.database,
      undefined,
      undefined,
      "high",
    );
    expect(mocks.createDraft).toHaveBeenCalledWith(
      deps.database,
      expect.objectContaining({ source: "CUSTOMER", waMessageId: "wa-audio-1" }),
    );
    expect(deps.channel.sendText).toHaveBeenCalledWith(
      "+5491100000002",
      expect.stringContaining("Confirmo tu pedido"),
    );
  });

  it("uses the same transcript-only parser path for an order modification", async () => {
    const { deps } = fixture({ modifyingOrderId: "order-existing" });

    await handleAudio(deps);

    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    expect(mocks.parse).toHaveBeenCalledWith(
      "http://llm.test",
      "secret-key",
      "gemini-test",
      "dos pepinos para retirar a las 18",
      deps.database,
      undefined,
      undefined,
      "high",
    );
    expect(mocks.modifyOrder).toHaveBeenCalledWith(
      deps.database,
      "order-existing",
      expect.objectContaining({ pickupTime: "18:00" }),
    );
    expect(mocks.createDraft).not.toHaveBeenCalled();
    expect(deps.channel.sendText).toHaveBeenCalledWith(
      "+5491100000002",
      expect.stringContaining("Actualicé tu pedido"),
    );
  });

  it.each([
    { mediaId: "media-1", setup: () => mocks.transcribe.mockRejectedValue(new Error("private")) },
    { mediaId: undefined, setup: () => {} },
  ])("asks for text with the existing fallback when audio cannot be used", async (testCase) => {
    const { deps } = fixture();
    testCase.setup();

    await handleCustomerMessage(
      deps,
      "+5491100000002",
      "wa-audio-1",
      "audio",
      undefined,
      testCase.mediaId,
    );

    expect(deps.channel.sendText).toHaveBeenCalledTimes(1);
    expect(deps.channel.sendText).toHaveBeenCalledWith(
      "+5491100000002",
      "No pude entender el audio. ¿Me lo podés escribir?",
    );
    expect(mocks.parse).not.toHaveBeenCalled();
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it("preserves the existing text-only parser path without transcription", async () => {
    const { deps } = fixture();

    await handleCustomerMessage(
      deps,
      "+5491100000002",
      "wa-text-1",
      "text",
      "dos pepinos para retirar a las 18",
      undefined,
    );

    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(mocks.parse).toHaveBeenCalledWith(
      "http://llm.test",
      "secret-key",
      "gemini-test",
      "dos pepinos para retirar a las 18",
      deps.database,
      undefined,
      undefined,
      "high",
    );
    expect(mocks.createDraft).toHaveBeenCalledTimes(1);
  });
});
