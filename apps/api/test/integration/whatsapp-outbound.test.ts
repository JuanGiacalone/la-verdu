import { createHmac } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWhatsAppChannel, type WhatsAppChannel } from "../../src/channels/whatsapp.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { registerConversationRoutes } from "../../src/routes/conversations.js";
import { registerWhatsAppWebhook, type WebhookDeps } from "../../src/webhooks/whatsapp.js";

type Row = Record<string, unknown>;
const APP_SECRET = "test-app-secret";
const PHONE = "+5491100000002";

function parameterValues(value: unknown, values: unknown[] = []): unknown[] {
  if (!value || typeof value !== "object") return values;
  if ("encoder" in value && "value" in value) {
    values.push((value as { value: unknown }).value);
  }
  if ("queryChunks" in value) {
    for (const chunk of (value as { queryChunks: unknown[] }).queryChunks) {
      parameterValues(chunk, values);
    }
  }
  return values;
}

class WebhookStore {
  readonly conversations: Row[] = [];
  readonly messages: Row[] = [];
  readonly audits: Row[] = [];
  readonly staff: Row[] = [];
  private sequence = 0;

  readonly database = {
    select: (fields?: unknown) => ({
      from: (table: object) => {
        let filters: unknown[] = [];
        const execute = () => {
          const rows = this.rows(table);
          if (filters.length === 0) return [...rows];
          return rows.filter((row) =>
            Object.values(row).some((value) => filters.some((filter) => filter === value)),
          );
        };
        const query = {
          where: (condition: unknown) => {
            filters = parameterValues(condition);
            return query;
          },
          orderBy: () => Promise.resolve(execute()),
          limit: async (count: number) => {
            const rows = execute();
            if (table === schema.message && fields) {
              return rows.filter((row) => filters.includes(row.waMessageId)).slice(0, count);
            }
            return rows.slice(0, count);
          },
        };
        return query;
      },
    }),
    insert: (table: object) => ({
      values: (values: Row) => {
        const execute = async () => {
          const row = { ...values };
          if (table === schema.conversation) {
            row.id ??= `conversation-${++this.sequence}`;
            row.state ??= "BOT";
            row.contextJson ??= {};
          } else if (table === schema.message) {
            row.id ??= `message-${++this.sequence}`;
            row.createdAt ??= new Date();
          } else if (table === schema.auditLog) {
            row.id ??= ++this.sequence;
            row.createdAt ??= new Date();
          }
          this.rows(table).push(row);
          return [row];
        };
        return Object.assign(execute(), { returning: execute });
      },
    }),
    update: (table: object) => ({
      set: (values: Row) => ({
        where: (condition: unknown) => {
          const execute = async () => {
            const filters = parameterValues(condition);
            const updated = this.rows(table).filter((row) =>
              Object.values(row).some((value) => filters.some((filter) => filter === value)),
            );
            for (const row of updated) Object.assign(row, values);
            return updated;
          };
          return Object.assign(execute(), { returning: execute });
        },
      }),
    }),
  } as unknown as Database;

  addConversation(): void {
    this.conversations.push({
      id: "conversation-1",
      phoneE164: PHONE,
      actorType: "CUSTOMER",
      state: "BOT",
      draftOrderId: null,
      contextJson: {},
      lastInboundAt: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
  }

  private rows(table: object): Row[] {
    if (table === schema.conversation) return this.conversations;
    if (table === schema.message) return this.messages;
    if (table === schema.auditLog) return this.audits;
    if (table === schema.staff) return this.staff;
    throw new Error("Unexpected table in test store");
  }
}

function payload(id = "wamid.inbound-1", timestamp = 1767225600) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "phone-number-id" },
              messages: [
                {
                  id,
                  from: PHONE.slice(1),
                  timestamp: String(timestamp),
                  type: "text",
                  text: { body: "Quiero hacer un pedido" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

function signature(body: string): string {
  return `sha256=${createHmac("sha256", APP_SECRET).update(body).digest("hex")}`;
}

function channel(): WhatsAppChannel {
  return createWhatsAppChannel({
    accessToken: "test-token",
    phoneNumberId: "phone-number-id",
    apiVersion: "v22.0",
    appSecret: APP_SECRET,
  });
}

async function appFor(
  store: WebhookStore,
  whatsapp: WhatsAppChannel,
  onMessage: WebhookDeps["onMessage"],
): Promise<FastifyInstance> {
  const app = Fastify();
  registerConversationRoutes(app, store.database);
  registerWhatsAppWebhook(app, {
    database: store.database,
    channel: whatsapp,
    appSecret: APP_SECRET,
    verifyToken: "verify-token",
    onMessage,
  });
  await app.ready();
  return app;
}

async function post(app: FastifyInstance, body = payload()) {
  return app.inject({
    method: "POST",
    url: "/webhooks/whatsapp",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature(body) },
    payload: body,
  });
}

describe("WhatsApp conversation activity", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    vi.unstubAllGlobals();
  });

  it("persists a normal AI outbound reply and exposes it in conversation detail", async () => {
    const store = new WebhookStore();
    store.addConversation();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ messages: [{ id: "wamid.ai-1" }] }),
      })),
    );
    const whatsapp = channel();
    app = await appFor(store, whatsapp, async ({ phoneE164 }) => {
      await whatsapp.sendText(phoneE164, "Respuesta de la IA");
    });

    expect((await post(app)).statusCode).toBe(200);
    await vi.waitFor(() => expect(store.messages).toHaveLength(2));

    expect(store.messages[1]).toMatchObject({
      waMessageId: "wamid.ai-1",
      conversationId: "conversation-1",
      direction: "OUTBOUND",
      type: "TEXT",
      bodyText: "Respuesta de la IA",
    });
    const detail = await app.inject("/admin/conversations/conversation-1");
    expect(detail.statusCode).toBe(200);
    expect(detail.json().messages).toHaveLength(2);
    expect(detail.json().messages[1]).toMatchObject({
      waMessageId: "wamid.ai-1",
      bodyText: "Respuesta de la IA",
    });
  });

  it("updates last inbound activity using the WhatsApp event timestamp", async () => {
    const store = new WebhookStore();
    store.addConversation();
    app = await appFor(store, channel(), async () => {});

    await post(app, payload("wamid.activity-1", 1767225666));
    await vi.waitFor(() => expect(store.messages).toHaveLength(1));

    expect(store.conversations[0]?.lastInboundAt).toEqual(new Date("2026-01-01T00:01:06.000Z"));
    expect(store.conversations[0]?.updatedAt).toBeInstanceOf(Date);
  });

  it("records a safe diagnostic and sends a Spanish fallback after processing fails", async () => {
    const store = new WebhookStore();
    store.addConversation();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ messages: [{ id: "wamid.fallback-1" }] }),
      })),
    );
    const whatsapp = channel();
    app = await appFor(store, whatsapp, async () => {
      throw new Error("Bearer secret and raw prompt must not be persisted");
    });

    await post(app);
    await vi.waitFor(() => expect(store.audits).toHaveLength(1));
    await vi.waitFor(() => expect(store.messages).toHaveLength(2));

    expect(store.messages[1]).toMatchObject({
      waMessageId: "wamid.fallback-1",
      direction: "OUTBOUND",
      bodyText: "Tuve un problema procesando tu mensaje. Intentemos de nuevo en unos segundos.",
    });
    expect(store.audits[0]).toMatchObject({
      actor: "application:ai",
      action: "AI_PROCESSING_ERROR",
      entity: "conversation",
      entityId: "conversation-1",
      afterJson: {
        stage: "message_processing",
        messageType: "text",
        errorName: "Error",
      },
    });
    expect(JSON.stringify(store.audits)).not.toContain("Bearer secret");
    expect(JSON.stringify(store.audits)).not.toContain("Quiero hacer un pedido");
  });

  it("preserves inbound deduplication and successful processing", async () => {
    const store = new WebhookStore();
    store.addConversation();
    const onMessage = vi.fn(async () => {});
    app = await appFor(store, channel(), onMessage);
    const body = payload("wamid.duplicate-1");

    expect((await post(app, body)).statusCode).toBe(200);
    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledTimes(1));
    expect((await post(app, body)).statusCode).toBe(200);
    await vi.waitFor(() => expect(store.messages).toHaveLength(1));

    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(store.messages[0]).toMatchObject({
      waMessageId: "wamid.duplicate-1",
      direction: "INBOUND",
    });
  });

  it("classifies processing and fallback transport failures without leaking secrets", async () => {
    const store = new WebhookStore();
    store.addConversation();
    const cause = Object.assign(new TypeError("fetch failed"), { code: "EAI_AGAIN" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));
    const whatsapp = channel();
    app = await appFor(store, whatsapp, async ({ phoneE164 }) => {
      await whatsapp.sendText(phoneE164, "Quiero hacer un pedido");
    });

    await post(app);
    await vi.waitFor(() => expect(store.audits).toHaveLength(2));

    expect(store.audits[0]).toMatchObject({
      action: "AI_PROCESSING_ERROR",
      afterJson: {
        stage: "message_processing",
        messageType: "text",
        errorName: "WhatsAppCallError",
        operation: "sendText",
        callStage: "request",
        errorCauseName: "TypeError",
        errorCauseCode: "EAI_AGAIN",
      },
    });
    expect(store.audits[1]).toMatchObject({
      action: "WHATSAPP_FALLBACK_ERROR",
      afterJson: {
        stage: "customer_fallback",
        errorName: "WhatsAppCallError",
        operation: "sendText",
        callStage: "request",
        errorCauseName: "TypeError",
        errorCauseCode: "EAI_AGAIN",
      },
    });
    const audits = JSON.stringify(store.audits);
    expect(audits).not.toContain("test-token");
    expect(audits).not.toContain(PHONE);
    expect(audits).not.toContain("Quiero hacer un pedido");
  });

  it("omits non-allowlisted cause codes from both diagnostics", async () => {
    const store = new WebhookStore();
    store.addConversation();
    const secretCode = "test-token";
    const cause = Object.assign(new TypeError("fetch failed"), { code: secretCode });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));
    const whatsapp = channel();
    app = await appFor(store, whatsapp, async ({ phoneE164 }) => {
      await whatsapp.sendText(phoneE164, "Quiero hacer un pedido");
    });

    await post(app);
    await vi.waitFor(() => expect(store.audits).toHaveLength(2));

    for (const audit of store.audits) {
      expect(audit.afterJson).not.toHaveProperty("errorCauseCode");
    }
    expect(JSON.stringify(store.audits)).not.toContain(secretCode);
  });
});
