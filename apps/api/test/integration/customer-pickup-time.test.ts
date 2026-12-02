import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCustomerMessage } from "../../src/customers/handler.js";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pickupPhone = "+5491100002001";
const failurePhone = "+5491100002002";

describe.skipIf(!testDatabaseUrl)("Customer pickup time and parser failure (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let pickupCustomerId: string;
  let failureCustomerId: string;

  const channel = {
    sendText: vi.fn(async (_to: string, _body: string) => undefined),
    downloadMedia: vi.fn(async (_mediaId: string) => Buffer.from("")),
  };
  const stt = { transcribe: vi.fn(async () => ({ text: "" })) };

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    const branch = expectRow(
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
    );
    await handle.db.insert(schema.product).values({ officialName: "Tomate perita", unit: "KG" });
    const customers = await handle.db
      .insert(schema.customer)
      .values([
        {
          phoneE164: pickupPhone,
          name: "Cliente Retiro",
          usualFulfillment: "PICKUP",
          preferredBranchId: branch.id,
          consentAt: new Date(),
        },
        {
          phoneE164: failurePhone,
          name: "Cliente Error",
          usualFulfillment: "PICKUP",
          preferredBranchId: branch.id,
          consentAt: new Date(),
        },
      ])
      .returning();
    pickupCustomerId = expectRow(
      customers.filter((customer) => customer.phoneE164 === pickupPhone),
      "pickup customer",
    ).id;
    failureCustomerId = expectRow(
      customers.filter((customer) => customer.phoneE164 === failurePhone),
      "failure customer",
    ).id;
  });

  beforeEach(() => {
    channel.sendText.mockClear();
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
    const calls = channel.sendText.mock.calls;
    return String(calls[calls.length - 1]?.[1] ?? "");
  }

  it("resumes the existing draft, saves pickup time, and asks for confirmation", async () => {
    const content = JSON.stringify({
      items: [{ productName: "Tomate perita", quantity: 1, unit: "KG" }],
      fulfillment: "PICKUP",
      pickupTime: null,
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ choices: [{ message: { content } }] }),
      text: async () => content,
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await send(pickupPhone, "pickup-1", "un kilo de tomate")).toBe("¿A qué hora retirás?");
    const confirmation = await send(pickupPhone, "pickup-2", "18:45");
    expect(confirmation).toContain("Confirmo tu pedido:");
    expect(confirmation).toContain("18:45");
    expect(confirmation).toContain("¿Está todo bien? Respondé sí para confirmar.");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const orders = await handle.db
      .select()
      .from(schema.order)
      .where(eq(schema.order.customerId, pickupCustomerId));
    expect(orders).toHaveLength(1);
    expect(orders[0]?.pickupTime).toBe("18:45:00");
    expect(orders[0]?.status).toBe("DRAFT");

    await send(pickupPhone, "pickup-3", "sí");
    const confirmed = await handle.db
      .select()
      .from(schema.order)
      .where(eq(schema.order.customerId, pickupCustomerId));
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]?.status).toBe("CONFIRMED");
  });

  it("returns a customer-visible fallback and persists a safe parser diagnostic", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Unavailable",
        text: async () => "Bearer raw-authorization",
      }),
    );

    expect(await send(failurePhone, "failure-1", "pedido privado")).toBe(
      "No pude procesar tu pedido. Intentá escribirlo de nuevo en unos segundos.",
    );
    const orders = await handle.db
      .select()
      .from(schema.order)
      .where(eq(schema.order.customerId, failureCustomerId));
    expect(orders).toHaveLength(0);

    const diagnostics = await handle.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "AI_PARSE_ERROR"));
    const diagnostic = expectRow(diagnostics, "AI parser diagnostic");
    expect(diagnostic.entity).toBe("order_parser");
    expect(diagnostic.afterJson).toMatchObject({ stage: "response", status: 503 });
    expect(JSON.stringify(diagnostic.afterJson)).not.toContain("raw-authorization");
    expect(JSON.stringify(diagnostic.afterJson)).not.toContain("secret-key");
    expect(JSON.stringify(diagnostic.afterJson)).not.toContain("pedido privado");
  });
});
