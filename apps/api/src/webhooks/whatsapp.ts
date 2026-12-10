import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  registerWhatsAppAudioMetadata,
  releaseWhatsAppAudioMetadata,
} from "../audio/transcribe.js";
import {
  enableWhatsAppOutboundPersistence,
  parseWebhookPayload,
  verifyWebhookSignature,
  WhatsAppCallError,
  type WhatsAppChannel,
} from "../channels/whatsapp.js";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";
import { recordDiagnostic } from "../diagnostics.js";

export interface WebhookDeps {
  readonly database: Database;
  readonly channel: WhatsAppChannel;
  readonly appSecret: string;
  readonly verifyToken: string;
  readonly onMessage: (event: {
    phoneE164: string;
    waMessageId: string;
    type: "text" | "audio" | "other";
    text?: string;
    mediaId?: string;
    mimeType?: string;
    durationSeconds?: number;
    fileSizeBytes?: number;
    contactName?: string;
    isStaff: boolean;
  }) => Promise<void>;
}

const SAFE_ERROR_CAUSE_CODES = new Set([
  "EAI_AGAIN",
  "EADDRNOTAVAIL",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ETIMEDOUT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function diagnosticDetails(base: Record<string, unknown>, error: unknown): Record<string, unknown> {
  const details: Record<string, unknown> = {
    ...base,
    errorName: error instanceof Error ? error.name : "Error",
  };
  if (error instanceof WhatsAppCallError) {
    details.operation = error.operation;
    details.callStage = error.stage;
    if (error.status !== undefined) {
      details.status = error.status;
    }
    const cause = error.cause;
    if (cause instanceof Error) {
      details.errorCauseName = cause.name;
    }
    if (
      cause &&
      typeof cause === "object" &&
      "code" in cause &&
      typeof cause.code === "string" &&
      SAFE_ERROR_CAUSE_CODES.has(cause.code)
    ) {
      details.errorCauseCode = cause.code;
    }
  }
  return details;
}

/**
 * Keeps the exact bytes of the request body so the signature can be checked
 * against what Meta actually signed. Scoped to the webhook route: JSON parsing
 * for every other route keeps Fastify's default behaviour.
 */
async function captureRawBody(
  request: unknown,
  _reply: unknown,
  payload: Readable,
): Promise<Readable> {
  const chunks: Buffer[] = [];
  for await (const chunk of payload) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  const raw = Buffer.concat(chunks);
  (request as { rawBody?: Buffer }).rawBody = raw;
  return Readable.from(raw);
}

export function registerWhatsAppWebhook(app: FastifyInstance, deps: WebhookDeps): void {
  enableWhatsAppOutboundPersistence(deps.channel, deps.database);
  app.decorate("whatsappChannel", deps.channel);

  // Handshake verification (GET).
  app.get("/webhooks/whatsapp", async (request, reply) => {
    const query = request.query as Record<string, string>;
    const mode = query["hub.mode"];
    const token = query["hub.verify_token"];
    const challenge = query["hub.challenge"];

    // An unset WHATSAPP_VERIFY_TOKEN defaults to "", which would make
    // `token === deps.verifyToken` true for an empty request parameter and
    // turn a missing credential into a silent, unexplainable 403 for Meta.
    // An empty configured token never validates.
    if (deps.verifyToken.length === 0) {
      return reply.code(403).send("Forbidden");
    }

    if (mode === "subscribe" && token === deps.verifyToken && challenge) {
      return reply.code(200).send(challenge);
    }
    return reply.code(403).send("Forbidden");
  });

  // Incoming messages (POST).
  app.post("/webhooks/whatsapp", { preParsing: captureRawBody }, async (request, reply) => {
    const signature = request.headers["x-hub-signature-256"] as string | undefined;
    // Meta signs the exact bytes it sent. Verifying against a re-serialized
    // body (JSON.stringify of the parsed object) rejects every payload whose
    // whitespace, escaping or key order differs from JavaScript's canonical
    // form, and the message is dropped with a 403 that looks random.
    const rawBody = (request as { rawBody?: Buffer }).rawBody;

    if (!rawBody || !verifyWebhookSignature(deps.appSecret, rawBody, signature)) {
      return reply.code(403).send({ error: "Invalid signature" });
    }

    // Respond 200 immediately; process asynchronously.
    reply.code(200).send({ status: "ok" });

    const event = parseWebhookPayload(request.body);
    if (!event) return;

    for (const msg of event.messages) {
      // Deduplicate by wa_message_id.
      const existing = await deps.database
        .select({ id: schema.message.id })
        .from(schema.message)
        .where(eq(schema.message.waMessageId, msg.waMessageId))
        .limit(1);

      if (existing.length > 0) {
        continue; // Already processed.
      }

      // Find or create conversation.
      let conversation = await deps.database
        .select()
        .from(schema.conversation)
        .where(eq(schema.conversation.phoneE164, msg.from))
        .limit(1);

      if (conversation.length === 0) {
        const actorType = (await isStaff(deps.database, msg.from)) ? "STAFF" : "CUSTOMER";
        const rows = await deps.database
          .insert(schema.conversation)
          .values({ phoneE164: msg.from, actorType })
          .returning();
        conversation = rows;
      }

      // Store the inbound message.
      const convId = conversation[0]?.id;
      if (convId) {
        await deps.database.insert(schema.message).values({
          waMessageId: msg.waMessageId,
          conversationId: convId,
          direction: "INBOUND",
          type: msg.type === "text" ? "TEXT" : msg.type === "audio" ? "AUDIO" : "OTHER",
          bodyText: msg.text ?? null,
        });
        const lastInboundAt =
          Number.isFinite(msg.timestamp) && msg.timestamp > 0
            ? new Date(msg.timestamp * 1000)
            : new Date();
        await deps.database
          .update(schema.conversation)
          .set({ lastInboundAt, updatedAt: new Date() })
          .where(eq(schema.conversation.id, convId));
      }

      // Check if sender is staff.
      const staffCheck = await deps.database
        .select({ id: schema.staff.id })
        .from(schema.staff)
        .where(eq(schema.staff.phoneE164, msg.from))
        .limit(1);
      const senderIsStaff = staffCheck.length > 0;

      // Process the message with short-lived provider metadata for audio validation.
      if (msg.type === "audio" && msg.mediaId) {
        registerWhatsAppAudioMetadata(msg.waMessageId, {
          mimeType: msg.mimeType,
          durationSeconds: msg.durationSeconds,
          fileSizeBytes: msg.fileSizeBytes,
        });
      }
      try {
        await deps.onMessage({
          phoneE164: msg.from,
          waMessageId: msg.waMessageId,
          type: msg.type,
          text: msg.text,
          mediaId: msg.mediaId,
          mimeType: msg.mimeType,
          durationSeconds: msg.durationSeconds,
          fileSizeBytes: msg.fileSizeBytes,
          contactName: msg.contactName,
          isStaff: senderIsStaff,
        });
      } catch (error) {
        if (convId) {
          await recordDiagnostic(deps.database, {
            action: "AI_PROCESSING_ERROR",
            entity: "conversation",
            entityId: convId,
            details: diagnosticDetails(
              { stage: "message_processing", messageType: msg.type },
              error,
            ),
          }).catch(() => {});
        }
        try {
          await deps.channel.sendText(
            msg.from,
            "Tuve un problema procesando tu mensaje. Intentemos de nuevo en unos segundos.",
          );
        } catch (fallbackError) {
          if (convId) {
            await recordDiagnostic(deps.database, {
              action: "WHATSAPP_FALLBACK_ERROR",
              entity: "conversation",
              entityId: convId,
              details: diagnosticDetails({ stage: "customer_fallback" }, fallbackError),
            }).catch(() => {});
          }
        }
      } finally {
        releaseWhatsAppAudioMetadata(msg.waMessageId);
      }
    }
  });
}

async function isStaff(database: Database, phone: string): Promise<boolean> {
  const rows = await database
    .select({ id: schema.staff.id })
    .from(schema.staff)
    .where(eq(schema.staff.phoneE164, phone))
    .limit(1);
  return rows.length > 0;
}
