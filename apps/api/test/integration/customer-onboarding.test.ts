import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCustomerMessage } from "../../src/customers/handler.js";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const branchFullName = "La Verdu - Sucursal Centro";

describe.skipIf(!testDatabaseUrl)("Customer onboarding (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let branchId: string;

  const channel = {
    sendText: vi.fn(async (_to: string, _body: string) => undefined),
    downloadMedia: vi.fn(async (_mediaId: string) => Buffer.from("")),
  };
  const stt = { transcribe: vi.fn(async () => ({ text: "" })) };

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    const branches = await handle.db
      .insert(schema.branch)
      .values({
        shortName: "CENTRO",
        fullName: branchFullName,
        opensAt: "08:00",
        closesAt: "20:00",
        dayStartAt: "08:00",
      })
      .returning();
    branchId = expectRow(branches, "branch").id;
  });

  beforeEach(() => {
    channel.sendText.mockClear();
  });

  afterAll(async () => {
    await handle?.close();
  });

  function deps() {
    return {
      database: handle.db,
      channel: channel as unknown as Parameters<typeof handleCustomerMessage>[0]["channel"],
      stt: stt as unknown as Parameters<typeof handleCustomerMessage>[0]["stt"],
      llmBaseUrl: "http://llm.test",
      llmApiKey: "",
      llmModel: "model-test",
    };
  }

  async function send(phone: string, id: string, text: string) {
    await handleCustomerMessage(deps(), phone, id, "text", text, undefined);
    const calls = channel.sendText.mock.calls;
    return String(calls[calls.length - 1]?.[1] ?? "");
  }

  it("preserves the supplied name and completes with the descriptive branch label", async () => {
    const phone = "+5491100001001";
    await send(phone, "onboarding-1", "Hola");
    await send(phone, "onboarding-2", "sí");
    await send(phone, "onboarding-3", "María");
    const branchReply = await send(phone, "onboarding-4", "retiro");
    expect(branchReply).toBe(`¿Cuál es tu sucursal preferida? (${branchFullName})`);
    expect(branchReply).not.toContain("(CENTRO)");

    const finalReply = await send(phone, "onboarding-5", branchFullName);
    expect(finalReply).toBe("Listo, María. Ya podés hacer tu pedido. ¿Qué necesitás?");
    expect(finalReply).not.toContain("undefined");

    const customers = await handle.db
      .select()
      .from(schema.customer)
      .where(eq(schema.customer.phoneE164, phone));
    const customer = expectRow(customers, "customer");
    expect(customer.name).toBe("María");
    expect(customer.preferredBranchId).toBe(branchId);
    expect(customer.usualFulfillment).toBe("PICKUP");
  });

  it("preserves delivery fulfillment and the separately supplied address", async () => {
    const phone = "+5491100001002";
    await send(phone, "delivery-1", "Hola");
    await send(phone, "delivery-2", "dale");
    await send(phone, "delivery-3", "Juan");
    await send(phone, "delivery-4", "domicilio");
    await send(phone, "delivery-5", "Calle Falsa 123");
    // The legacy branch code remains accepted even though the prompt shows fullName.
    const finalReply = await send(phone, "delivery-6", "CENTRO");
    expect(finalReply).toBe("Listo, Juan. Ya podés hacer tu pedido. ¿Qué necesitás?");

    const customers = await handle.db
      .select()
      .from(schema.customer)
      .where(eq(schema.customer.phoneE164, phone));
    const customer = expectRow(customers, "customer");
    expect(customer.name).toBe("Juan");
    expect(customer.addressText).toBe("Calle Falsa 123");
    expect(customer.usualFulfillment).toBe("DELIVERY");
  });
});
