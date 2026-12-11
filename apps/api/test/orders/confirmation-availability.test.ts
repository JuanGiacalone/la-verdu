import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerDeps } from "../../src/customers/handler.js";
import { handleCustomerMessage } from "../../src/customers/handler.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";

const mocks = vi.hoisted(() => ({
  answerQuery: vi.fn(),
  buildPrintJobData: vi.fn(),
  cancelOrder: vi.fn(),
  confirmOrder: vi.fn(),
  createDraftOrder: vi.fn(),
  createPrintJob: vi.fn(),
  findLatestOrder: vi.fn(),
  formatOrderSummary: vi.fn(),
  isBranchClosed: vi.fn(),
  modifyOrder: vi.fn(),
  supersedeOldJobs: vi.fn(),
  validateOrder: vi.fn(),
}));

vi.mock("../../src/customers/queries.js", () => ({ answerCustomerQuery: mocks.answerQuery }));
vi.mock("../../src/orders/service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/orders/service.js")>();
  mocks.validateOrder.mockImplementation(actual.validateOrder);
  return {
    ...actual,
    cancelOrder: mocks.cancelOrder,
    confirmOrder: mocks.confirmOrder,
    createDraftOrder: mocks.createDraftOrder,
    findLatestOrder: mocks.findLatestOrder,
    formatOrderSummary: mocks.formatOrderSummary,
    modifyOrder: mocks.modifyOrder,
    validateOrder: mocks.validateOrder,
  };
});
vi.mock("../../src/printing/build-job-data.js", () => ({
  buildPrintJobData: mocks.buildPrintJobData,
  isBranchClosed: mocks.isBranchClosed,
}));
vi.mock("../../src/printing/queue.js", () => ({
  createPrintJob: mocks.createPrintJob,
  supersedeOldJobs: mocks.supersedeOldJobs,
}));

const phone = "+5491100000002";
const branch = { id: "branch-1", fullName: "Sucursal Original", active: true, priority: 1 };
const alternativeBranch = {
  id: "branch-2",
  fullName: "Sucursal Alternativa",
  active: true,
  priority: 2,
};
const product = { id: "product-1", officialName: "Tomate perita" };
const storedItem = { productId: product.id, quantity: "2", unit: "KG" as const };

interface FixtureOptions {
  readonly status?: "DRAFT" | "CONFIRMED";
  readonly availabilityResults?: readonly (readonly object[])[];
  readonly branchResults?: readonly (readonly object[])[];
}

function fixture(options: FixtureOptions = {}) {
  const updates: Array<{ table: object; values: unknown }> = [];
  const availabilityResults = [
    ...(options.availabilityResults ?? [[{ availability: "AVAILABLE" }]]),
  ];
  const branchResults = [...(options.branchResults ?? [[]])];
  const customer = {
    id: "customer-1",
    phoneE164: phone,
    consentAt: new Date("2026-01-01T00:00:00.000Z"),
    preferredBranchId: branch.id,
    usualFulfillment: "PICKUP" as const,
    addressText: null,
    orderCount: 0,
  };
  const conversation = {
    id: "conversation-1",
    phoneE164: phone,
    contextJson: { pendingOrderId: "order-1", pendingConfirmation: true, keepMe: "unchanged" },
  };
  const order = {
    id: "order-1",
    customerId: customer.id,
    status: options.status ?? "DRAFT",
    version: options.status === "CONFIRMED" ? 2 : 1,
    preferredBranchId: branch.id,
    fulfillingBranchId: branch.id,
    fulfillment: "PICKUP" as const,
    paymentMethodId: "payment-1",
  };

  const database = {
    select: () => ({
      from: (table: object) => {
        const rows = (): readonly unknown[] => {
          if (table === schema.customer) return [customer];
          if (table === schema.conversation) return [conversation];
          if (table === schema.order) return [order];
          if (table === schema.orderItem) return [storedItem];
          if (table === schema.product) return [product];
          if (table === schema.paymentMethod) return [{ label: "Efectivo" }];
          if (table === schema.branchProductDay) return availabilityResults.shift() ?? [];
          if (table === schema.branch) return branchResults.shift() ?? [];
          return [];
        };
        const execute = async () => rows();
        const then = (
          resolve: (value: readonly unknown[]) => unknown,
          reject: (reason: unknown) => unknown,
        ) => execute().then(resolve, reject);
        return {
          where: () => ({ limit: execute, then }),
          limit: execute,
          innerJoin: () => ({ where: execute }),
          then,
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
    sendText: vi.fn(async (_to: string, _body: string) => "wamid.outbound-1"),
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
  };
  return { deps, channel, updates };
}

async function confirmPendingOrder(deps: CustomerDeps) {
  await handleCustomerMessage(deps, phone, "wa-confirm-1", "text", "sí", undefined);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.answerQuery.mockResolvedValue(null);
  mocks.confirmOrder.mockResolvedValue(42);
  mocks.buildPrintJobData.mockResolvedValue({ previewText: "print payload" });
  mocks.isBranchClosed.mockResolvedValue(false);
  mocks.createPrintJob.mockResolvedValue(undefined);
  mocks.supersedeOldJobs.mockResolvedValue(undefined);
});

describe("confirmation-time availability revalidation", () => {
  it.each(["UNAVAILABLE", "PENDING_CHECK"] as const)(
    "keeps a draft pending and names affected products when an item is %s",
    async (availability) => {
      const { deps, channel, updates } = fixture({
        availabilityResults: [[{ availability }]],
        branchResults: [[]],
      });

      await confirmPendingOrder(deps);

      expect(mocks.validateOrder).toHaveBeenCalledWith(deps.database, branch.id, [
        { productId: product.id, quantity: 2, unit: "KG" },
      ]);
      expect(mocks.confirmOrder).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
      expect(channel.sendText).toHaveBeenCalledTimes(1);
      const message = String(channel.sendText.mock.calls[0]?.[1] ?? "");
      expect(message).toContain(product.officialName);
      expect(message).toContain("sigue sin confirmar");
      expect(message).toMatch(/quitar o cambiar/i);
      expect(message).toMatch(/cancelar/i);
      expect(mocks.createPrintJob).not.toHaveBeenCalled();
    },
  );

  it("offers a derived branch as a choice instead of confirming or switching silently", async () => {
    const { deps, channel, updates } = fixture({
      availabilityResults: [[{ availability: "UNAVAILABLE" }], [{ availability: "AVAILABLE" }]],
      branchResults: [[branch, alternativeBranch], [alternativeBranch]],
    });

    await confirmPendingOrder(deps);

    expect(mocks.confirmOrder).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
    expect(channel.sendText).toHaveBeenCalledTimes(1);
    const message = String(channel.sendText.mock.calls[0]?.[1] ?? "");
    expect(message).toContain(product.officialName);
    expect(message).toContain(alternativeBranch.fullName);
    expect(message).toMatch(/elegir|preferís|querés/i);
    expect(message).toMatch(/quitar o cambiar/i);
    expect(message).toMatch(/cancelar/i);
  });

  it("preserves the successful draft confirmation response and print job", async () => {
    const { deps, channel, updates } = fixture();

    await confirmPendingOrder(deps);

    expect(mocks.validateOrder).toHaveBeenCalledTimes(1);
    expect(mocks.confirmOrder).toHaveBeenCalledWith(deps.database, "order-1");
    expect(updates).toEqual([
      {
        table: schema.conversation,
        values: {
          contextJson: {
            lastOrderId: "order-1",
            lastOrderNumber: 42,
            fulfillingBranchId: branch.id,
            confirmedAt: expect.any(String),
          },
        },
      },
    ]);
    expect(channel.sendText).toHaveBeenCalledWith(
      phone,
      "Listo, tu pedido #42 quedó confirmado. Pagás con Efectivo al retirar. Los precios son referenciales y pueden cambiar. El total final lo define el peso en la balanza.",
    );
    expect(mocks.createPrintJob).toHaveBeenCalledWith(
      deps.database,
      expect.objectContaining({ orderId: "order-1", branchId: branch.id, kind: "NEW" }),
    );
  });

  it("preserves confirmed-order modification confirmation without draft revalidation", async () => {
    const { deps, channel } = fixture({ status: "CONFIRMED" });

    await confirmPendingOrder(deps);

    expect(mocks.validateOrder).not.toHaveBeenCalled();
    expect(mocks.confirmOrder).toHaveBeenCalledWith(deps.database, "order-1");
    expect(mocks.supersedeOldJobs).toHaveBeenCalledWith(deps.database, "order-1", 2);
    expect(mocks.createPrintJob).toHaveBeenCalledWith(
      deps.database,
      expect.objectContaining({ orderId: "order-1", kind: "MODIFICATION" }),
    );
    expect(channel.sendText).toHaveBeenCalledWith(
      phone,
      expect.stringContaining("tu pedido #42 quedó confirmado"),
    );
  });
});
