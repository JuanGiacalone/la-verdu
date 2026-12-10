import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { suppressCustomerData } from "../../src/privacy/arco.js";
import { registerPrivacyRoutes } from "../../src/routes/privacy.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const originalPhone = "+5491100004001";

describe.skipIf(!testDatabaseUrl)("Customer suppression (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let app: FastifyInstance;
  let customerId: string;
  let routeCustomerId: string;

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);

    customerId = expectRow(
      await handle.db
        .insert(schema.customer)
        .values({
          phoneE164: originalPhone,
          name: "Cristian",
          addressText: "Calle Falsa 123",
          consentAt: new Date("2026-01-01T00:00:00Z"),
        })
        .returning(),
      "customer",
    ).id;

    await handle.db.insert(schema.conversation).values({
      phoneE164: originalPhone,
      actorType: "CUSTOMER",
    });
    await handle.db.insert(schema.order).values({
      customerId,
      fulfillment: "PICKUP",
      pickupTime: "18:00",
      status: "CONFIRMED",
      source: "CUSTOMER",
    });

    routeCustomerId = expectRow(
      await handle.db
        .insert(schema.customer)
        .values({ phoneE164: "+5491100004002", name: "Cliente Ruta" })
        .returning(),
      "route customer",
    ).id;
    await handle.db.insert(schema.conversation).values({
      phoneE164: "+5491100004002",
      actorType: "CUSTOMER",
    });

    app = Fastify();
    registerPrivacyRoutes(app, handle.db);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  it("anonymizes the customer and its conversation without breaking E.164 constraints", async () => {
    await expect(suppressCustomerData(handle.db, customerId)).resolves.toBe(true);

    const customer = expectRow(
      await handle.db.select().from(schema.customer).where(eq(schema.customer.id, customerId)),
      "customer",
    );
    expect(customer.phoneE164).toMatch(/^\+[1-9][0-9]{7,14}$/);
    expect(customer.phoneE164).not.toBe(originalPhone);
    expect(customer.name).toBeNull();
    expect(customer.addressText).toBeNull();
    expect(customer.consentAt).toBeNull();
    expect(customer.preferredBranchId).toBeNull();

    const conversation = expectRow(
      await handle.db
        .select()
        .from(schema.conversation)
        .where(eq(schema.conversation.phoneE164, customer.phoneE164)),
      "conversation",
    );
    expect(conversation.phoneE164).toBe(customer.phoneE164);

    const orders = await handle.db
      .select()
      .from(schema.order)
      .where(eq(schema.order.customerId, customerId));
    expect(orders).toHaveLength(1);
  });

  it("handles the web DELETE without a JSON content-type", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: `/admin/privacy/suppress/${routeCustomerId}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });

    const customer = expectRow(
      await handle.db.select().from(schema.customer).where(eq(schema.customer.id, routeCustomerId)),
      "route customer",
    );
    expect(customer.phoneE164).toMatch(/^\+[1-9][0-9]{7,14}$/);
  });

  it("returns false for an unknown customer", async () => {
    await expect(
      suppressCustomerData(handle.db, "00000000-0000-4000-8000-000000000000"),
    ).resolves.toBe(false);
  });
});
