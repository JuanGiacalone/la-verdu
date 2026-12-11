import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerDeps } from "../../src/customers/handler.js";
import { handleCustomerMessage } from "../../src/customers/handler.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";

const mocks = vi.hoisted(() => ({
  answerQuery: vi.fn(),
  cancelOrder: vi.fn(),
  createDraft: vi.fn(),
  findLatestOrder: vi.fn(),
  formatSummary: vi.fn(),
  mapItems: vi.fn(),
  modifyOrder: vi.fn(),
  parse: vi.fn(),
  validateOrder: vi.fn(),
}));

vi.mock("../../src/orders/parser.js", () => ({
  parseCustomerOrder: mocks.parse,
  mapParsedItemsToProducts: mocks.mapItems,
}));
vi.mock("../../src/customers/queries.js", () => ({ answerCustomerQuery: mocks.answerQuery }));
vi.mock("../../src/orders/service.js", () => ({
  cancelOrder: mocks.cancelOrder,
  confirmOrder: vi.fn(),
  createDraftOrder: mocks.createDraft,
  findLatestOrder: mocks.findLatestOrder,
  formatOrderSummary: mocks.formatSummary,
  modifyOrder: mocks.modifyOrder,
  validateOrder: mocks.validateOrder,
}));

const phone = "+5491100000002";
const GENERIC_FALLBACK = "No entendí qué productos querés. ¿Me lo podés escribir de otra forma?";
const postOrder = {
  lastOrderId: "order-1",
  lastOrderNumber: 42,
  fulfillingBranchId: "branch-fulfilling",
  confirmedAt: new Date().toISOString(),
};

function fixture(contextJson: Record<string, unknown> = postOrder) {
  const updates: Array<{ table: object; values: unknown }> = [];
  const customer = {
    id: "customer-1",
    phoneE164: phone,
    name: "Cristian",
    consentAt: new Date("2026-01-01T00:00:00.000Z"),
    preferredBranchId: "branch-1",
    usualFulfillment: "PICKUP" as const,
    addressText: null,
  };
  const conversation = { id: "conversation-1", phoneE164: phone, contextJson };
  const database = {
    select: () => ({
      from: (table: object) => {
        const rows = () => {
          if (table === schema.customer) return [customer];
          if (table === schema.conversation) return [conversation];
          if (table === schema.branch) {
            return [{ id: "branch-fulfilling", deliveryEnabled: true, fullName: "Centro" }];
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
    downloadMedia: vi.fn(async () => Buffer.from("")),
  };
  const deps: CustomerDeps = {
    database,
    channel,
    stt: { transcribe: vi.fn() },
    llmBaseUrl: "http://llm.test",
    llmApiKey: "secret-key",
    llmModel: "model-test",
  };
  return { deps, channel, updates };
}

async function send(deps: CustomerDeps, text: string) {
  await handleCustomerMessage(deps, phone, `wa-${text}`, "text", text, undefined);
  expect(deps.channel.sendText).toHaveBeenCalledTimes(1);
  return String(vi.mocked(deps.channel.sendText).mock.calls[0]?.[1] ?? "");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.answerQuery.mockResolvedValue(null);
  mocks.parse.mockResolvedValue({
    items: [{ productName: "Pepino", quantity: 2, unit: "UNIT" }],
    fulfillment: "PICKUP",
    pickupTime: "18:00",
  });
  mocks.mapItems.mockResolvedValue([
    { productId: "product-2", productName: "Pepino", quantity: 2, unit: "UNIT" },
  ]);
  mocks.validateOrder.mockResolvedValue({
    valid: true,
    derived: false,
    errors: [],
    unavailableItems: [],
  });
  mocks.modifyOrder.mockResolvedValue(2);
  mocks.formatSummary.mockResolvedValue("1 kg Tomate perita\n2 u Pepino\nRetiro 18:00");
  mocks.createDraft.mockResolvedValue("order-new");
});

describe("post-order follow-ups", () => {
  it.each(["Gracias", "Muchas gracias!", "Perfecto, gracias"])(
    "answers thanks or small talk without invoking the product parser: %s",
    async (text) => {
      const { deps } = fixture();
      const response = await send(deps, text);
      expect(response).toMatch(/de nada|avisame/i);
      expect(response).not.toBe(GENERIC_FALLBACK);
      expect(mocks.parse).not.toHaveBeenCalled();
      expect(mocks.mapItems).not.toHaveBeenCalled();
    },
  );

  it.each(["¿Cuándo llega?", "¿Cuánto tarda?", "¿Cómo pago?"])(
    "routes ETA and payment follow-ups through the query helper: %s",
    async (text) => {
      const { deps } = fixture();
      mocks.answerQuery.mockResolvedValue("Respuesta de consulta");
      expect(await send(deps, text)).toBe("Respuesta de consulta");
      expect(mocks.answerQuery).toHaveBeenCalledWith(deps.database, expect.anything(), text);
      expect(mocks.parse).not.toHaveBeenCalled();
    },
  );

  it("appends to the stored order and asks for confirmation with the full summary", async () => {
    const { deps, updates } = fixture();
    const response = await send(deps, "Agregame 2 pepinos");

    expect(mocks.validateOrder).toHaveBeenCalledWith(deps.database, postOrder.fulfillingBranchId, [
      { productId: "product-2", quantity: 2, unit: "UNIT" },
    ]);
    expect(mocks.modifyOrder).toHaveBeenCalledWith(deps.database, "order-1", {
      items: [{ productId: "product-2", quantity: 2, unit: "UNIT", requestedText: "Pepino" }],
      itemMode: "append",
    });
    expect(response).toBe(
      "Actualicé tu pedido #42. Te confirmo el resumen:\n1 kg Tomate perita\n2 u Pepino\nRetiro 18:00\n¿Está todo bien? Respondé sí para confirmar.",
    );
    expect(updates).toContainEqual({
      table: schema.conversation,
      values: { contextJson: { pendingOrderId: "order-1", pendingConfirmation: true } },
    });
  });

  it("uses a targeted clarification when an append has no mapped products", async () => {
    const { deps, updates } = fixture();
    mocks.mapItems.mockResolvedValue([]);
    const response = await send(deps, "Agregame eso que te dije");
    expect(response).toContain("pedido #42");
    expect(response).toMatch(/agregar/i);
    expect(response).not.toBe(GENERIC_FALLBACK);
    expect(mocks.modifyOrder).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it("clarifies an ambiguous product message instead of using the generic fallback", async () => {
    const { deps } = fixture();
    const response = await send(deps, "tomate");
    expect(response).toContain("pedido #42");
    expect(response).toMatch(/agregar|nuevo pedido/i);
    expect(response).not.toBe(GENERIC_FALLBACK);
    expect(mocks.parse).not.toHaveBeenCalled();
  });

  it("invalidates the follow-up state when a fresh order starts", async () => {
    const { deps, updates } = fixture();
    await send(deps, "Quiero hacer un nuevo pedido de 2 pepinos");
    expect(mocks.createDraft).toHaveBeenCalled();
    expect(updates).toContainEqual({ table: schema.conversation, values: { contextJson: {} } });
    expect(updates.at(-1)?.values).toEqual({
      contextJson: { pendingOrderId: "order-new", pendingConfirmation: true },
    });
  });

  it("preserves cancellation of the latest confirmed order", async () => {
    const { deps } = fixture();
    mocks.findLatestOrder.mockResolvedValue("order-1");
    expect(await send(deps, "cancelar")).toBe("Cancelé tu pedido. ¿Necesitás algo más?");
    expect(mocks.cancelOrder).toHaveBeenCalledWith(deps.database, "order-1");
    expect(mocks.parse).not.toHaveBeenCalled();
  });

  it("expires old follow-up state and resumes the normal order flow", async () => {
    const { deps } = fixture({ ...postOrder, confirmedAt: "2020-01-01T00:00:00.000Z" });
    await send(deps, "tomate");
    expect(mocks.parse).toHaveBeenCalledTimes(1);
    expect(mocks.createDraft).toHaveBeenCalled();
  });
});
