import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { registerConversationRoutes } from "../../src/routes/conversations.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

interface ListedConversation {
  id: string;
  phoneE164: string;
  customerName: string | null;
  lastMessage: {
    bodyText: string | null;
    transcript: string | null;
    createdAt: string;
  } | null;
}

describe.skipIf(!testDatabaseUrl)("Conversation list preview (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let app: FastifyInstance;
  let conversationId: string;

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);

    const customer = expectRow(
      await handle.db
        .insert(schema.customer)
        .values({ phoneE164: "+5491100003001", name: "Cristian" })
        .returning(),
      "customer",
    );

    const conversation = expectRow(
      await handle.db
        .insert(schema.conversation)
        .values({ phoneE164: customer.phoneE164, actorType: "CUSTOMER" })
        .returning(),
      "conversation",
    );
    conversationId = conversation.id;

    const otherConversation = expectRow(
      await handle.db
        .insert(schema.conversation)
        .values({ phoneE164: "+5491100003002", actorType: "CUSTOMER" })
        .returning(),
      "conversation without messages",
    );

    await handle.db.insert(schema.message).values([
      {
        conversationId,
        waMessageId: "wa-preview-1",
        direction: "INBOUND",
        type: "TEXT",
        bodyText: "Hola, quiero dos pepinos",
        createdAt: new Date("2026-01-01T12:00:00.000Z"),
      },
      {
        conversationId,
        waMessageId: "wa-preview-2",
        direction: "OUTBOUND",
        type: "TEXT",
        bodyText: "Listo, 2 u Pepino",
        createdAt: new Date("2026-01-01T12:01:00.000Z"),
      },
      {
        conversationId: otherConversation.id,
        waMessageId: "wa-preview-unrelated",
        direction: "OUTBOUND",
        type: "TEXT",
        bodyText: "Mensaje de otra conversación",
      },
    ]);

    app = Fastify();
    registerConversationRoutes(app, handle.db);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  it("returns the latest message and customer name in one list request", async () => {
    const response = await app.inject({ method: "GET", url: "/admin/conversations" });
    expect(response.statusCode).toBe(200);

    const rows = response.json() as ListedConversation[];
    const selected = expectRow(
      rows.filter((row) => row.id === conversationId),
      "listed conversation",
    );

    expect(selected.customerName).toBe("Cristian");
    expect(selected.lastMessage).toMatchObject({
      bodyText: "Listo, 2 u Pepino",
      transcript: null,
    });
    expect(selected.lastMessage?.createdAt).toBeTruthy();
  });

  it("keeps the customer name and messages when opening the detail", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/admin/conversations/${conversationId}`,
    });
    expect(response.statusCode).toBe(200);

    const detail = response.json() as ListedConversation & {
      messages: Array<{ bodyText: string | null }>;
    };
    expect(detail.customerName).toBe("Cristian");
    expect(detail.messages.map((message) => message.bodyText)).toEqual([
      "Hola, quiero dos pepinos",
      "Listo, 2 u Pepino",
    ]);
  });

  it("does not leak the last message between conversations", async () => {
    const response = await app.inject({ method: "GET", url: "/admin/conversations" });
    const rows = response.json() as ListedConversation[];
    const other = expectRow(
      rows.filter((row) => row.phoneE164 === "+5491100003002"),
      "other conversation",
    );

    expect(other.customerName).toBeNull();
    expect(other.lastMessage).toMatchObject({
      bodyText: "Mensaje de otra conversación",
    });
  });
});
