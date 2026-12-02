import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WhatsAppChannel } from "../../src/channels/whatsapp.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { registerConversationRoutes } from "../../src/routes/conversations.js";

const conversation = {
  id: "conversation-1",
  phoneE164: "+5491100000001",
  actorType: "CUSTOMER",
  state: "BOT",
  draftOrderId: null,
  contextJson: {},
  lastInboundAt: new Date("2026-01-01T12:00:00.000Z"),
  createdAt: new Date("2026-01-01T11:00:00.000Z"),
  updatedAt: new Date("2026-01-01T12:00:00.000Z"),
};

type StoredMessage = {
  waMessageId: string;
  conversationId: string;
  direction: string;
  type: string;
  bodyText: string;
};

describe("conversation admin routes", () => {
  let app: FastifyInstance;
  let messages: StoredMessage[];
  let updates: Record<string, unknown>[];
  let events: string[];
  let sendText: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    messages = [];
    updates = [];
    events = [];
    sendText = vi.fn(async () => {
      events.push("provider");
      return "wamid.manual-1";
    });

    const select = (fields?: unknown) => ({
      from: (table: unknown) => {
        const query = {
          where: () => query,
          orderBy: () => Promise.resolve(table === schema.conversation ? [conversation] : messages),
          limit: async () => {
            if (table === schema.conversation) return [conversation];
            if (fields) return [];
            return messages;
          },
        };
        return query;
      },
    });
    const database = {
      select,
      insert: (table: unknown) => ({
        values: async (values: StoredMessage) => {
          expect(table).toBe(schema.message);
          events.push("insert");
          messages.push(values);
        },
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => {
          expect(table).toBe(schema.conversation);
          updates.push(values);
          return {
            where: () => ({ returning: async () => [conversation] }),
          };
        },
      }),
    } as unknown as Database;

    app = Fastify();
    app.decorate("whatsappChannel", {
      sendText,
    } as unknown as WhatsAppChannel);
    registerConversationRoutes(app, database);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("sends a manual reply before storing its provider message id", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/admin/conversations/conversation-1/reply",
      payload: { text: "Respuesta manual" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, waMessageId: "wamid.manual-1" });
    expect(sendText).toHaveBeenCalledWith("+5491100000001", "Respuesta manual");
    expect(events).toEqual(["provider", "insert"]);
    expect(messages).toEqual([
      {
        waMessageId: "wamid.manual-1",
        conversationId: "conversation-1",
        direction: "OUTBOUND",
        type: "TEXT",
        bodyText: "Respuesta manual",
      },
    ]);
  });

  it("returns a visible provider failure without storing a successful local reply", async () => {
    sendText.mockRejectedValueOnce(new Error("provider unavailable"));
    const response = await app.inject({
      method: "POST",
      url: "/admin/conversations/conversation-1/reply",
      payload: { text: "No debe guardarse" },
    });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({
      error: "No se pudo enviar el mensaje por WhatsApp. Intentá nuevamente.",
    });
    expect(messages).toEqual([]);
    expect(events).toEqual([]);
  });

  it("preserves list, detail, validation and resolve behavior", async () => {
    const list = await app.inject("/admin/conversations");
    expect(list.statusCode).toBe(200);
    expect(list.json()[0]).toMatchObject({ id: "conversation-1", phoneE164: "+5491100000001" });

    const detail = await app.inject("/admin/conversations/conversation-1");
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ id: "conversation-1", messages: [] });

    const invalid = await app.inject({
      method: "POST",
      url: "/admin/conversations/conversation-1/reply",
      payload: { text: "" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({ error: "Texto requerido." });
    expect(sendText).not.toHaveBeenCalled();

    const resolved = await app.inject({
      method: "POST",
      url: "/admin/conversations/conversation-1/resolve",
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toEqual({ ok: true });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ state: "CLOSED" });
  });
});
