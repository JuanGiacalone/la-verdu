import { createHmac } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeWhatsAppAudio } from "../../src/audio/transcribe.js";
import { parseWebhookPayload, type WhatsAppChannel } from "../../src/channels/whatsapp.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { geminiTranscribe } from "../../src/llm/gemini.js";
import { registerWhatsAppWebhook, type WebhookDeps } from "../../src/webhooks/whatsapp.js";

vi.mock("../../src/llm/gemini.js", () => ({ geminiTranscribe: vi.fn() }));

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
  readonly conversations: Row[] = [
    {
      id: "conversation-1",
      phoneE164: PHONE,
      actorType: "CUSTOMER",
      contextJson: {},
    },
  ];
  readonly messages: Row[] = [];
  readonly audits: Row[] = [];
  readonly staff: Row[] = [];
  messageLookups = 0;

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
        if (table === schema.message && fields) this.messageLookups += 1;
        const query = {
          where: (condition: unknown) => {
            filters = parameterValues(condition);
            return query;
          },
          limit: async (count: number) => execute().slice(0, count),
        };
        return query;
      },
    }),
    insert: (table: object) => ({
      values: (values: Row) => {
        const execute = async () => {
          const row = { ...values };
          if (table === schema.message) row.id ??= "message-1";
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

  private rows(table: object): Row[] {
    if (table === schema.conversation) return this.conversations;
    if (table === schema.message) return this.messages;
    if (table === schema.auditLog) return this.audits;
    if (table === schema.staff) return this.staff;
    throw new Error("Unexpected table in test store");
  }
}

function audioPayload(id = "wamid.audio-1") {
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
                  timestamp: "1767225600",
                  type: "audio",
                  audio: {
                    id: "media-audio-1",
                    mime_type: "audio/ogg; codecs=opus",
                    duration: "12",
                    file_size: 10,
                  },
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

async function post(app: FastifyInstance, body: string) {
  return app.inject({
    method: "POST",
    url: "/webhooks/whatsapp",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature(body) },
    payload: body,
  });
}

beforeEach(() => {
  vi.mocked(geminiTranscribe).mockResolvedValue("dos pepinos");
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("WhatsApp audio webhook metadata", () => {
  it("parses MIME, duration, and declared byte size from the inbound audio", () => {
    expect(parseWebhookPayload(JSON.parse(audioPayload()))).toEqual({
      phoneNumberId: "phone-number-id",
      messages: [
        {
          waMessageId: "wamid.audio-1",
          from: PHONE,
          type: "audio",
          text: undefined,
          mediaId: "media-audio-1",
          mimeType: "audio/ogg; codecs=opus",
          durationSeconds: 12,
          fileSizeBytes: 10,
          timestamp: 1767225600,
          contactName: undefined,
        },
      ],
    });
  });

  it("keeps wa_message_id dedupe while making validated metadata available to the handler", async () => {
    const store = new WebhookStore();
    const channel: WhatsAppChannel = {
      sendText: vi.fn(async () => "wamid.outbound-1"),
      sendTemplate: vi.fn(async () => "wamid.outbound-template-1"),
      downloadMedia: vi.fn(async () => Buffer.from("raw-audio")),
    };
    const onMessage = vi.fn<WebhookDeps["onMessage"]>(async (message) => {
      await transcribeWhatsAppAudio(
        {
          database: store.database,
          channel,
          llmApiKey: "secret-key",
          llmModel: "gemini-test",
        },
        { waMessageId: message.waMessageId, mediaId: message.mediaId as string },
      );
    });
    const app = Fastify();
    registerWhatsAppWebhook(app, {
      database: store.database,
      channel,
      appSecret: APP_SECRET,
      verifyToken: "verify-token",
      onMessage,
    });
    await app.ready();

    expect((await post(app, audioPayload())).statusCode).toBe(200);
    await vi.waitFor(() => expect(store.messages[0]?.transcript).toBe("dos pepinos"));
    expect((await post(app, audioPayload())).statusCode).toBe(200);
    await vi.waitFor(() => expect(store.messageLookups).toBe(2));

    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        waMessageId: "wamid.audio-1",
        mediaId: "media-audio-1",
        mimeType: "audio/ogg; codecs=opus",
        durationSeconds: 12,
        fileSizeBytes: 10,
      }),
    );
    expect(channel.downloadMedia).toHaveBeenCalledTimes(1);
    expect(geminiTranscribe).toHaveBeenCalledTimes(1);
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0]).toMatchObject({
      waMessageId: "wamid.audio-1",
      type: "AUDIO",
      transcript: "dos pepinos",
    });
    expect(JSON.stringify(store.audits)).not.toContain("raw-audio");
    expect(JSON.stringify(store.audits)).not.toContain("dos pepinos");

    await app.close();
  });
});
