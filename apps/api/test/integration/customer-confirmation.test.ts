import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/config.js";
import { handleCustomerMessage } from "../../src/customers/handler.js";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const config: AppConfig = {
  nodeEnv: "test",
  port: 0,
  databaseUrl: testDatabaseUrl ?? "postgres://unused",
  timezone: "America/Argentina/Buenos_Aires",
  logLevel: "silent",
  whatsappAppSecret: "",
  whatsappVerifyToken: "",
  whatsappAccessToken: "",
  whatsappPhoneNumberId: "",
  whatsappApiVersion: "v22.0",
  llmBaseUrl: "http://localhost:8082",
  llmApiKey: "",
  llmModel: "llm-stub",
  llmThinkingLevel: "high",
  sttBaseUrl: "http://localhost:8083",
  sttApiKey: "",
  sttModel: "stt-stub",
  printerAddress: "tcp://127.0.0.1:9100",
  printerPort: 9100,
};

const MOCK_LLM_RESPONSE = {
  choices: [
    {
      message: {
        content: JSON.stringify({
          items: [
            { productName: "Tomate perita", quantity: 2, unit: "KG" },
            { productName: "Lechuga crespa", quantity: 1, unit: "UNIT" },
          ],
          fulfillment: "PICKUP",
          pickupTime: "18:00",
          deliveryAddress: null,
          notes: null,
        }),
      },
    },
  ],
};

describe.skipIf(!testDatabaseUrl)("Customer order confirmation (integration)", () => {
  if (!testDatabaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for integration tests");
  }
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let branchId: string;
  let customerId: string;
  const phone = "+5491100000999";

  const channel = {
    sendText: vi.fn(async (_to: string, _body: string) => undefined),
    downloadMedia: vi.fn(async (_mediaId: string) => Buffer.from("")),
  };
  const stt = {
    transcribe: vi.fn(async () => ({ text: "" })),
  };

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);

    // Seed minimal data: branch + products + customer with consent.
    const db = handle.db;
    const branchRows = await db
      .insert(schema.branch)
      .values({
        shortName: "TEST",
        fullName: "Sucursal Test",
        address: "Calle Test 123",
        opensAt: "08:00",
        closesAt: "20:00",
        dayStartAt: "08:00",
        priority: 1,
        active: true,
      })
      .returning();
    branchId = expectRow(branchRows, "branch").id;

    await db.insert(schema.product).values([
      { officialName: "Tomate perita", unit: "KG", active: true },
      { officialName: "Lechuga crespa", unit: "UNIT", active: true },
    ]);

    const customerRows = await db
      .insert(schema.customer)
      .values({
        phoneE164: phone,
        name: "Cliente Test",
        usualFulfillment: "PICKUP",
        preferredBranchId: branchId,
        consentAt: new Date(),
      })
      .returning();
    customerId = expectRow(customerRows, "customer").id;

    // Mock fetch to return a valid LLM JSON response.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => MOCK_LLM_RESPONSE,
        text: async () => JSON.stringify(MOCK_LLM_RESPONSE),
      })),
    );
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await handle?.close();
  });

  it("does not confirm the order until the customer says 'sí'", async () => {
    const deps = {
      database: handle.db,
      channel: channel as unknown as Parameters<typeof handleCustomerMessage>[0]["channel"],
      stt: stt as unknown as Parameters<typeof handleCustomerMessage>[0]["stt"],
      llmBaseUrl: config.llmBaseUrl,
      llmApiKey: config.llmApiKey,
      llmModel: config.llmModel,
    };

    // First message: order request.
    await handleCustomerMessage(
      deps,
      phone,
      "wa-msg-1",
      "text",
      "quiero 2 kg de tomate y una lechuga",
      undefined,
    );

    // The bot should have sent a confirmation summary asking for "sí".
    expect(channel.sendText).toHaveBeenCalled();
    const lastCall = channel.sendText.mock.calls[channel.sendText.mock.calls.length - 1];
    const sentText = String(lastCall?.[1] ?? "");
    expect(sentText).toMatch(/¿Está todo bien\?|resumen|confirm/i);
    expect(sentText).toContain("2 kg Tomate perita");
    expect(sentText).toContain("1 u Lechuga crespa");
    expect(sentText).not.toContain("1 unit Lechuga crespa");

    // There should be a DRAFT order, not a CONFIRMED one.
    const orders = await handle.db
      .select()
      .from(schema.order)
      .where(eq(schema.order.customerId, customerId));
    expect(orders.length).toBe(1);
    expect(orders[0]?.status).toBe("DRAFT");

    // Reset mock calls for the confirmation step.
    channel.sendText.mockClear();

    // Second message: explicit confirmation.
    await handleCustomerMessage(deps, phone, "wa-msg-2", "text", "sí", undefined);

    // The order should now be CONFIRMED.
    const ordersAfter = await handle.db
      .select()
      .from(schema.order)
      .where(eq(schema.order.customerId, customerId));
    expect(ordersAfter.length).toBe(1);
    expect(ordersAfter[0]?.status).toBe("CONFIRMED");
  });

  it("renders countable products as units in the customer summary", async () => {
    await handle.db.insert(schema.product).values({
      officialName: "Pepino",
      unit: "UNIT",
      active: true,
    });
    const unitPhone = "+5491100000997";
    await handle.db.insert(schema.customer).values({
      phoneE164: unitPhone,
      name: "Cliente Unidades",
      usualFulfillment: "PICKUP",
      preferredBranchId: branchId,
      consentAt: new Date(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [{ productName: "Pepino", quantity: 2, unit: "UNIT" }],
                  fulfillment: "PICKUP",
                  pickupTime: "18:00",
                  deliveryAddress: null,
                  notes: null,
                }),
              },
            },
          ],
        }),
        text: async () => "",
      })),
    );
    const deps = {
      database: handle.db,
      channel: channel as unknown as Parameters<typeof handleCustomerMessage>[0]["channel"],
      stt: stt as unknown as Parameters<typeof handleCustomerMessage>[0]["stt"],
      llmBaseUrl: config.llmBaseUrl,
      llmApiKey: config.llmApiKey,
      llmModel: config.llmModel,
    };

    channel.sendText.mockClear();
    await handleCustomerMessage(deps, unitPhone, "wa-unit-1", "text", "dos pepinos", undefined);

    const sentText = String(
      channel.sendText.mock.calls[channel.sendText.mock.calls.length - 1]?.[1] ?? "",
    );
    expect(sentText).toContain("2 u Pepino");
    expect(sentText).not.toContain("2 unit Pepino");
  });

  it.each([
    {
      availability: "UNAVAILABLE" as const,
      phone: "+5491100000996",
      productName: "Frutilla",
    },
    {
      availability: "PENDING_CHECK" as const,
      phone: "+5491100000995",
      productName: "Morron rojo",
    },
  ])(
    "keeps the draft and pending context when an item becomes $availability before confirmation",
    async ({ availability, phone: confirmationPhone, productName }) => {
      const product = expectRow(
        await handle.db
          .insert(schema.product)
          .values({ officialName: productName, unit: "KG", active: true })
          .returning(),
        "confirmation product",
      );
      const customer = expectRow(
        await handle.db
          .insert(schema.customer)
          .values({
            phoneE164: confirmationPhone,
            name: "Cliente Revalidación",
            usualFulfillment: "PICKUP",
            preferredBranchId: branchId,
            consentAt: new Date(),
          })
          .returning(),
        "confirmation customer",
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    items: [{ productName, quantity: 1, unit: "KG" }],
                    fulfillment: "PICKUP",
                    pickupTime: "18:00",
                    deliveryAddress: null,
                    notes: null,
                  }),
                },
              },
            ],
          }),
          text: async () => "",
        })),
      );
      const deps = {
        database: handle.db,
        channel: channel as unknown as Parameters<typeof handleCustomerMessage>[0]["channel"],
        stt: stt as unknown as Parameters<typeof handleCustomerMessage>[0]["stt"],
        llmBaseUrl: config.llmBaseUrl,
        llmApiKey: config.llmApiKey,
        llmModel: config.llmModel,
      };

      await handleCustomerMessage(
        deps,
        confirmationPhone,
        `wa-revalidation-draft-${availability}`,
        "text",
        `quiero 1 kg de ${productName}`,
        undefined,
      );

      const draft = expectRow(
        await handle.db.select().from(schema.order).where(eq(schema.order.customerId, customer.id)),
        "draft order",
      );
      expect(draft.status).toBe("DRAFT");
      const contextBefore = expectRow(
        await handle.db
          .select()
          .from(schema.conversation)
          .where(eq(schema.conversation.phoneE164, confirmationPhone)),
        "draft conversation",
      );
      expect(contextBefore.contextJson).toMatchObject({
        pendingOrderId: draft.id,
        pendingConfirmation: true,
      });

      const today = new Date().toISOString().split("T")[0] ?? "";
      await handle.db.insert(schema.branchProductDay).values({
        branchId,
        productId: product.id,
        businessDate: today,
        availability,
      });
      channel.sendText.mockClear();

      await handleCustomerMessage(
        deps,
        confirmationPhone,
        `wa-revalidation-confirm-${availability}`,
        "text",
        "sí",
        undefined,
      );

      const orderAfter = expectRow(
        await handle.db.select().from(schema.order).where(eq(schema.order.id, draft.id)),
        "revalidated order",
      );
      expect(orderAfter.status).toBe("DRAFT");
      expect(orderAfter.confirmedAt).toBeNull();
      const contextAfter = expectRow(
        await handle.db
          .select()
          .from(schema.conversation)
          .where(eq(schema.conversation.phoneE164, confirmationPhone)),
        "revalidated conversation",
      );
      expect(contextAfter.contextJson).toEqual(contextBefore.contextJson);
      expect(contextAfter.contextJson).toMatchObject({
        pendingOrderId: draft.id,
        pendingConfirmation: true,
      });
      const customerAfter = expectRow(
        await handle.db.select().from(schema.customer).where(eq(schema.customer.id, customer.id)),
        "revalidated customer",
      );
      expect(customerAfter.orderCount).toBe(0);
      expect(
        await handle.db.select().from(schema.printJob).where(eq(schema.printJob.orderId, draft.id)),
      ).toEqual([]);
      expect(channel.sendText).toHaveBeenCalledTimes(1);
      const message = String(channel.sendText.mock.calls[0]?.[1] ?? "");
      expect(message).toContain(productName);
      expect(message).toMatch(/quitar o cambiar/i);
      expect(message).toMatch(/cancelar/i);
    },
  );

  it("uses descriptive branch labels when an order is derived", async () => {
    const derivedBranch = expectRow(
      await handle.db
        .insert(schema.branch)
        .values({
          shortName: "ALT",
          fullName: "La Verdu - Sucursal Alternativa",
          opensAt: "08:00",
          closesAt: "20:00",
          dayStartAt: "08:00",
          priority: 2,
        })
        .returning(),
      "derived branch",
    );
    const products = await handle.db.select().from(schema.product);
    const today = new Date().toISOString().split("T")[0] ?? "";
    await handle.db
      .delete(schema.branchProductDay)
      .where(
        and(
          inArray(schema.branchProductDay.branchId, [branchId, derivedBranch.id]),
          eq(schema.branchProductDay.businessDate, today),
        ),
      );
    await handle.db.insert(schema.branchProductDay).values(
      products.flatMap((product) => [
        {
          branchId,
          productId: product.id,
          businessDate: today,
          availability: "UNAVAILABLE" as const,
        },
        {
          branchId: derivedBranch.id,
          productId: product.id,
          businessDate: today,
          availability: "AVAILABLE" as const,
        },
      ]),
    );
    const derivedPhone = "+5491100000998";
    await handle.db.insert(schema.customer).values({
      phoneE164: derivedPhone,
      name: "Cliente Derivado",
      usualFulfillment: "PICKUP",
      preferredBranchId: branchId,
      consentAt: new Date(),
    });
    const deps = {
      database: handle.db,
      channel: channel as unknown as Parameters<typeof handleCustomerMessage>[0]["channel"],
      stt: stt as unknown as Parameters<typeof handleCustomerMessage>[0]["stt"],
      llmBaseUrl: config.llmBaseUrl,
      llmApiKey: config.llmApiKey,
      llmModel: config.llmModel,
    };

    await handleCustomerMessage(
      deps,
      derivedPhone,
      "wa-derived-1",
      "text",
      "quiero tomate y lechuga",
      undefined,
    );

    const derivation = channel.sendText.mock.calls.find((call) =>
      String(call[1]).includes("no tenemos todos los productos"),
    );
    expect(derivation?.[1]).toBe(
      "En Sucursal Test no tenemos todos los productos. Tu pedido se prepara en La Verdu - Sucursal Alternativa, donde sí los tenemos. Podés retirarlo allí o pedir envío desde esa sucursal.",
    );
    expect(String(derivation?.[1])).not.toContain("En TEST");
    expect(String(derivation?.[1])).not.toContain("en ALT,");
  });
});
