import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCustomerMessage } from "../../src/customers/handler.js";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const customerPhone = "+5491100002101";
const customerWithoutOrdersPhone = "+5491100002102";

describe.skipIf(!testDatabaseUrl)("Customer questions (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let branchId: string;
  let customerId: string;
  let customerWithoutOrdersId: string;
  const fetchMock = vi.fn();

  const channel = {
    sendText: vi.fn(async (_to: string, _body: string) => undefined),
    downloadMedia: vi.fn(async (_mediaId: string) => Buffer.from("")),
  };
  const stt = { transcribe: vi.fn(async () => ({ text: "" })) };

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    branchId = expectRow(
      await handle.db
        .insert(schema.branch)
        .values({
          shortName: "CENTRO",
          fullName: "La Verdu - Sucursal Centro",
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
        })
        .returning(),
      "branch",
    ).id;
    await handle.db.insert(schema.product).values({ officialName: "Tomate perita", unit: "KG" });
    await handle.db.insert(schema.business).values({
      name: "La Verdu",
      phoneE164: "+5491100009999",
    });
    const paymentMethods = await handle.db
      .insert(schema.paymentMethod)
      .values([
        { code: "CASH", label: "Efectivo", active: true },
        { code: "TRANSFER", label: "Transferencia", active: true },
        { code: "MERCADO_PAGO", label: "Mercado Pago", active: false },
        { code: "CURRENT_ACCOUNT", label: "Cuenta corriente", active: true },
      ])
      .returning();
    await handle.db.insert(schema.branchPaymentMethod).values(
      paymentMethods.map((method) => ({
        branchId,
        paymentMethodId: method.id,
        enabled: method.code !== "CURRENT_ACCOUNT",
      })),
    );
    const customers = await handle.db
      .insert(schema.customer)
      .values([
        {
          phoneE164: customerPhone,
          name: "Cristian",
          usualFulfillment: "DELIVERY",
          preferredBranchId: branchId,
          consentAt: new Date(),
        },
        {
          phoneE164: customerWithoutOrdersPhone,
          name: "Cliente Nuevo",
          usualFulfillment: "PICKUP",
          preferredBranchId: branchId,
          consentAt: new Date(),
        },
      ])
      .returning();
    customerId = expectRow(
      customers.filter((customer) => customer.phoneE164 === customerPhone),
      "customer",
    ).id;
    customerWithoutOrdersId = expectRow(
      customers.filter((customer) => customer.phoneE164 === customerWithoutOrdersPhone),
      "customer without orders",
    ).id;
  });

  beforeEach(async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
    channel.sendText.mockClear();
    await handle.db.delete(schema.order);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await handle?.close();
  });

  function deps() {
    return {
      database: handle.db,
      channel: channel as unknown as Parameters<typeof handleCustomerMessage>[0]["channel"],
      stt: stt as unknown as Parameters<typeof handleCustomerMessage>[0]["stt"],
      llmBaseUrl: "http://llm.test",
      llmApiKey: "secret-key",
      llmModel: "model-test",
    };
  }

  async function send(phone: string, id: string, text: string) {
    await handleCustomerMessage(deps(), phone, id, "text", text, undefined);
    expect(channel.sendText).toHaveBeenCalledTimes(1);
    return String(channel.sendText.mock.calls[0]?.[1] ?? "");
  }

  async function insertConfirmedOrder(input: {
    customerId?: string;
    fulfillment: "PICKUP" | "DELIVERY";
    confirmedAt: Date;
    deliveryTime?: string;
    pickupTime?: string;
    prepStatus?: "PENDING" | "IN_PREPARATION" | "READY" | "DELIVERED";
  }) {
    return expectRow(
      await handle.db
        .insert(schema.order)
        .values({
          customerId: input.customerId ?? customerId,
          preferredBranchId: branchId,
          fulfillingBranchId: branchId,
          fulfillment: input.fulfillment,
          status: "CONFIRMED",
          source: "CUSTOMER",
          confirmedAt: input.confirmedAt,
          deliveryTime: input.deliveryTime ?? null,
          pickupTime: input.pickupTime ?? null,
          prepStatus: input.prepStatus ?? "PENDING",
        })
        .returning(),
      "confirmed order",
    );
  }

  it("answers the customer's name without calling the LLM or creating an order", async () => {
    expect(await send(customerPhone, "query-name", "Cómo me llamo?")).toBe(
      "Tu nombre registrado es Cristian.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await handle.db.select().from(schema.order).where(eq(schema.order.customerId, customerId)),
    ).toHaveLength(0);
  });

  it("answers with the latest confirmed delivery order and its recorded time", async () => {
    const older = await insertConfirmedOrder({
      fulfillment: "DELIVERY",
      confirmedAt: new Date("2026-01-01T12:00:00Z"),
      deliveryTime: "17:00",
      prepStatus: "IN_PREPARATION",
    });
    const latest = await insertConfirmedOrder({
      fulfillment: "DELIVERY",
      confirmedAt: new Date("2026-01-02T12:00:00Z"),
      deliveryTime: "18:30",
      prepStatus: "READY",
    });

    const response = await send(
      customerPhone,
      "query-latest-order",
      "Hola Cristian cuando me llega el pedido?",
    );
    expect(response).toBe(
      `Tu pedido #${latest.orderNumber} está listo. Horario de entrega: 18:30. Los horarios habituales de entrega son después de las 12:00 (mediodía), 14:00 y 16:30. Para confirmar el ETA final, hacé una llamada telefónica común (no WhatsApp) al +5491100009999.`,
    );
    expect(response).not.toContain(`#${older.orderNumber}`);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await handle.db.select().from(schema.order).where(eq(schema.order.customerId, customerId)),
    ).toHaveLength(2);
  });

  it("does not invent an ETA when the latest order has no delivery time", async () => {
    const order = await insertConfirmedOrder({
      fulfillment: "DELIVERY",
      confirmedAt: new Date("2026-01-02T12:00:00Z"),
      prepStatus: "PENDING",
    });

    expect(await send(customerPhone, "query-no-eta", "¿Cuál es el estado de mi pedido?")).toBe(
      `Tu pedido #${order.orderNumber} está confirmado y pendiente de preparación. Todavía no tiene un horario de entrega cargado.`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["¿Cuándo llega?", "¿Cuánto tarda?"])(
    "answers a generic ETA question without inventing a final time: %s",
    async (text) => {
      const order = await insertConfirmedOrder({
        fulfillment: "DELIVERY",
        confirmedAt: new Date("2026-01-02T12:00:00Z"),
        prepStatus: "PENDING",
      });

      expect(await send(customerPhone, `query-generic-eta-${text}`, text)).toBe(
        `Tu pedido #${order.orderNumber} está confirmado y pendiente de preparación. Todavía no tiene un horario de entrega cargado. Los horarios habituales de entrega son después de las 12:00 (mediodía), 14:00 y 16:30. Para confirmar el ETA final, hacé una llamada telefónica común (no WhatsApp) al +5491100009999.`,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(["¿Cómo pago?", "¿Qué medios de pago tienen?"])(
    "answers generic payment questions with only active and enabled methods: %s",
    async (text) => {
      await insertConfirmedOrder({
        fulfillment: "DELIVERY",
        confirmedAt: new Date("2026-01-02T12:00:00Z"),
      });
      expect(await send(customerPhone, `query-payment-${text}`, text)).toBe(
        "Los medios de pago disponibles son: Efectivo, Transferencia.",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("answers pickup status with the recorded pickup time", async () => {
    const order = await insertConfirmedOrder({
      fulfillment: "PICKUP",
      confirmedAt: new Date("2026-01-02T12:00:00Z"),
      pickupTime: "19:15",
      prepStatus: "READY",
    });

    expect(await send(customerPhone, "query-pickup", "¿Cómo viene mi pedido?")).toBe(
      `Tu pedido #${order.orderNumber} está listo para retirar. Horario de retiro: 19:15.`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("explains when the customer has no confirmed order", async () => {
    expect(await send(customerWithoutOrdersPhone, "query-no-order", "¿Dónde está mi pedido?")).toBe(
      "Todavía no tenés un pedido confirmado. Si querés, decime qué productos necesitás y te ayudo a armarlo.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await handle.db
        .select()
        .from(schema.order)
        .where(eq(schema.order.customerId, customerWithoutOrdersId)),
    ).toHaveLength(0);
  });

  it.each([
    "Quiero hacer un pedido de 2 kg de tomate para cuando llegue a casa",
    "Quiero un pedido de 2 kg de tomate para cuando llegue a casa",
    "Necesito un pedido de 2 kg de tomate para cuando llegue a casa",
    "Pedido de 2 kg de tomate para cuando llegue a casa",
  ])("does not steal new-order phrasing: %s", async (text) => {
    const content = JSON.stringify({
      items: [{ productName: "Tomate perita", quantity: 2, unit: "KG" }],
      fulfillment: "PICKUP",
      pickupTime: "18:00",
      deliveryAddress: null,
      notes: null,
    });
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content } }] }),
      text: async () => content,
    });

    const response = await send(customerPhone, `new-order-${text}`, text);

    expect(response).toContain("Confirmo tu pedido:");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const orders = await handle.db
      .select()
      .from(schema.order)
      .where(eq(schema.order.customerId, customerId));
    expect(orders).toHaveLength(1);
    expect(orders[0]?.status).toBe("DRAFT");
  });

  it("answers a greeting without treating it as a product order", async () => {
    expect(await send(customerPhone, "query-greeting", "Hola")).toBe(
      "¡Hola, Cristian! ¿Querés hacer un pedido o consultar por uno que ya hiciste?",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
