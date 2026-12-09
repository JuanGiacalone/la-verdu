import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";

export type WhatsAppCallStage = "request" | "response" | "parse";

export class WhatsAppCallError extends Error {
  readonly operation: string;
  readonly stage: WhatsAppCallStage;
  readonly status?: number;

  constructor(
    operation: string,
    stage: WhatsAppCallStage,
    message: string,
    options?: { cause?: unknown; status?: number },
  ) {
    super(message, options);
    this.name = "WhatsAppCallError";
    this.operation = operation;
    this.stage = stage;
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}

async function whatsappRequest(
  operation: string,
  url: string,
  init: Parameters<typeof fetch>[1],
): Promise<Awaited<ReturnType<typeof fetch>>> {
  try {
    return await fetch(url, init);
  } catch (cause) {
    throw new WhatsAppCallError(operation, "request", "WhatsApp request failed", { cause });
  }
}

async function whatsappJson(
  operation: string,
  response: Awaited<ReturnType<typeof fetch>>,
): Promise<unknown> {
  try {
    return await response.json();
  } catch (cause) {
    throw new WhatsAppCallError(
      operation,
      "response",
      "WhatsApp response body was not valid JSON",
      {
        cause,
        status: response.status,
      },
    );
  }
}

async function whatsappErrorBody(
  operation: string,
  response: Awaited<ReturnType<typeof fetch>>,
): Promise<string> {
  try {
    return await response.text();
  } catch (cause) {
    throw new WhatsAppCallError(operation, "response", "WhatsApp error body could not be read", {
      cause,
      status: response.status,
    });
  }
}

function providerMessageId(operation: string, data: unknown): string {
  if (!data || typeof data !== "object") {
    throw new WhatsAppCallError(operation, "parse", "WhatsApp returned an unexpected payload");
  }
  const messages = (data as { messages?: unknown }).messages;
  if (messages == null) return "";
  if (!Array.isArray(messages)) {
    throw new WhatsAppCallError(operation, "parse", "WhatsApp returned malformed messages");
  }
  const first = messages[0];
  if (!first || typeof first !== "object") return "";
  const id = (first as { id?: unknown }).id;
  return typeof id === "string" ? id : "";
}

const outboundPersistence = new WeakMap<WhatsAppChannel, Database>();

/** Connects the shared channel to conversation storage without changing sender call sites. */
export function enableWhatsAppOutboundPersistence(
  channel: WhatsAppChannel,
  database: Database,
): void {
  outboundPersistence.set(channel, database);
}

/** Stores a provider-accepted text message once, preserving the message table invariants. */
export async function persistWhatsAppOutboundMessage(
  database: Database,
  phoneE164: string,
  waMessageId: string,
  bodyText: string,
): Promise<void> {
  if (!waMessageId) throw new Error("WhatsApp did not return a message id");
  const conversations = await database
    .select()
    .from(schema.conversation)
    .where(eq(schema.conversation.phoneE164, phoneE164))
    .limit(1);
  const conversation = conversations[0];
  if (!conversation) return;

  const existing = await database
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(eq(schema.message.waMessageId, waMessageId))
    .limit(1);
  if (existing.length > 0) return;

  await database.insert(schema.message).values({
    waMessageId,
    conversationId: conversation.id,
    direction: "OUTBOUND",
    type: "TEXT",
    bodyText,
  });
}

export interface WhatsAppInboundMessage {
  readonly waMessageId: string;
  readonly from: string; // E.164 without +
  readonly type: "text" | "audio" | "other";
  readonly text?: string;
  readonly mediaId?: string;
  readonly timestamp: number;
  readonly contactName?: string;
}

export interface WhatsAppInboundEvent {
  readonly phoneNumberId: string;
  readonly messages: readonly WhatsAppInboundMessage[];
}

export interface WhatsAppChannel {
  /** Send a text message. Returns the WhatsApp message id. */
  sendText(to: string, body: string): Promise<string>;
  /** Send a template message (for messages outside the 24h window). */
  sendTemplate(
    to: string,
    templateName: string,
    language: string,
    components?: unknown[],
  ): Promise<string>;
  /** Download media by id. Returns the raw bytes. */
  downloadMedia(mediaId: string): Promise<Buffer>;
}

export interface WhatsAppChannelConfig {
  readonly accessToken: string;
  readonly phoneNumberId: string;
  readonly apiVersion: string;
  readonly appSecret: string;
}

/**
 * Verifies the X-Hub-Signature-256 header against the raw body.
 * Returns true if the signature is valid.
 */
export function verifyWebhookSignature(
  appSecret: string,
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
): boolean {
  if (!signatureHeader?.startsWith("sha256=")) {
    return false;
  }
  const expected = createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const provided = signatureHeader.slice("sha256=".length);
  // Constant-time comparison.
  if (expected.length !== provided.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < expected.length; i += 1) {
    result |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return result === 0;
}

/**
 * Parses a WhatsApp Cloud API webhook payload into a structured event.
 * Returns null if the payload is not a messages event.
 */
export function parseWebhookPayload(payload: unknown): WhatsAppInboundEvent | null {
  if (typeof payload !== "object" || payload === null) return null;
  const body = payload as Record<string, unknown>;
  if (body.object !== "whatsapp_business_account") return null;

  const entries = body.entry as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(entries)) return null;

  const messages: WhatsAppInboundMessage[] = [];
  let phoneNumberId = "";

  for (const entry of entries) {
    const changes = entry.changes as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = change.value as Record<string, unknown> | undefined;
      if (!value || change.field !== "messages") continue;

      const metadata = value.metadata as Record<string, unknown> | undefined;
      if (metadata?.phone_number_id) {
        phoneNumberId = String(metadata.phone_number_id);
      }

      const rawMessages = value.messages as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(rawMessages)) continue;

      const contacts = value.contacts as Array<Record<string, unknown>> | undefined;
      const contactMap = new Map<string, string>();
      if (Array.isArray(contacts)) {
        for (const c of contacts) {
          const profile = c.profile as Record<string, unknown> | undefined;
          if (c.wa_id && profile?.name) {
            contactMap.set(String(c.wa_id), String(profile.name));
          }
        }
      }

      for (const msg of rawMessages) {
        const from = String(msg.from ?? "");
        const id = String(msg.id ?? "");
        const timestamp = Number(msg.timestamp ?? 0);
        const type = msg.type === "text" ? "text" : msg.type === "audio" ? "audio" : "other";

        let text: string | undefined;
        let mediaId: string | undefined;

        if (type === "text") {
          const textObj = msg.text as Record<string, unknown> | undefined;
          text = textObj ? String(textObj.body ?? "") : undefined;
        } else if (type === "audio") {
          const audioObj = msg.audio as Record<string, unknown> | undefined;
          mediaId = audioObj ? String(audioObj.id ?? "") : undefined;
        }

        messages.push({
          waMessageId: id,
          from: `+${from}`,
          type,
          text,
          mediaId,
          timestamp,
          contactName: contactMap.get(from),
        });
      }
    }
  }

  if (messages.length === 0) return null;

  return { phoneNumberId, messages };
}

/**
 * Creates a WhatsApp channel that talks to the Cloud API.
 */
export function createWhatsAppChannel(config: WhatsAppChannelConfig): WhatsAppChannel {
  const baseUrl = `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}`;

  const channel: WhatsAppChannel = {
    async sendText(to, body) {
      if (typeof to !== "string") {
        throw new WhatsAppCallError("sendText", "request", "WhatsApp recipient is invalid");
      }
      const response = await whatsappRequest("sendText", `${baseUrl}/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.accessToken}`,
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: to.replace(/^\+/, ""),
          type: "text",
          text: { body },
        }),
      });
      if (!response.ok) {
        const body = await whatsappErrorBody("sendText", response);
        throw new WhatsAppCallError(
          "sendText",
          "response",
          `WhatsApp sendText failed: ${response.status} ${body}`,
          { status: response.status },
        );
      }
      const data = await whatsappJson("sendText", response);
      const waMessageId = providerMessageId("sendText", data);
      const database = outboundPersistence.get(channel);
      if (database) {
        await persistWhatsAppOutboundMessage(database, to, waMessageId, body);
      } else if (!waMessageId) {
        throw new Error("WhatsApp did not return a message id");
      }
      return waMessageId;
    },

    async sendTemplate(to, templateName, language, components) {
      if (typeof to !== "string") {
        throw new WhatsAppCallError("sendTemplate", "request", "WhatsApp recipient is invalid");
      }
      const response = await whatsappRequest("sendTemplate", `${baseUrl}/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.accessToken}`,
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: to.replace(/^\+/, ""),
          type: "template",
          template: {
            name: templateName,
            language: { code: language },
            components: components ?? [],
          },
        }),
      });
      if (!response.ok) {
        const body = await whatsappErrorBody("sendTemplate", response);
        throw new WhatsAppCallError(
          "sendTemplate",
          "response",
          `WhatsApp sendTemplate failed: ${response.status} ${body}`,
          { status: response.status },
        );
      }
      const data = await whatsappJson("sendTemplate", response);
      return providerMessageId("sendTemplate", data);
    },

    async downloadMedia(mediaId) {
      // First get the media URL.
      const metaResponse = await whatsappRequest(
        "media_meta",
        `https://graph.facebook.com/${config.apiVersion}/${mediaId}`,
        {
          headers: { authorization: `Bearer ${config.accessToken}` },
        },
      );
      if (!metaResponse.ok) {
        await whatsappErrorBody("media_meta", metaResponse);
        throw new WhatsAppCallError(
          "media_meta",
          "response",
          `WhatsApp media meta failed: ${metaResponse.status}`,
          { status: metaResponse.status },
        );
      }
      const meta = await whatsappJson("media_meta", metaResponse);
      if (!meta || typeof meta !== "object") {
        throw new WhatsAppCallError(
          "media_meta",
          "parse",
          "WhatsApp returned an unexpected payload",
        );
      }
      const mediaUrl = (meta as { url?: unknown }).url;
      if (typeof mediaUrl !== "string" || !mediaUrl) {
        throw new Error("WhatsApp media URL missing");
      }

      const mediaResponse = await whatsappRequest("media_download", mediaUrl, {
        headers: { authorization: `Bearer ${config.accessToken}` },
      });
      if (!mediaResponse.ok) {
        await whatsappErrorBody("media_download", mediaResponse);
        throw new WhatsAppCallError(
          "media_download",
          "response",
          `WhatsApp media download failed: ${mediaResponse.status}`,
          { status: mediaResponse.status },
        );
      }
      let buffer: ArrayBuffer;
      try {
        buffer = await mediaResponse.arrayBuffer();
      } catch (cause) {
        throw new WhatsAppCallError(
          "media_download",
          "response",
          "WhatsApp media body could not be read",
          {
            cause,
            status: mediaResponse.status,
          },
        );
      }
      if (!(buffer instanceof ArrayBuffer)) {
        throw new WhatsAppCallError(
          "media_download",
          "parse",
          "WhatsApp returned an unexpected media body",
        );
      }
      return Buffer.from(buffer);
    },
  };
  return channel;
}
