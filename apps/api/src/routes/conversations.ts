import { desc, eq, getTableColumns, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { persistWhatsAppOutboundMessage, type WhatsAppChannel } from "../channels/whatsapp.js";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";

export interface ConversationPreviewMessage {
  readonly id: string;
  readonly direction: string;
  readonly type: string;
  readonly bodyText: string | null;
  readonly transcript: string | null;
  readonly createdAt: string;
}

export function registerConversationRoutes(app: FastifyInstance, database: Database): void {
  app.get("/admin/conversations", async (_request, reply) => {
    const lastMessage = sql<ConversationPreviewMessage | null>`(
      select jsonb_build_object(
        'id', m.id,
        'direction', m.direction,
        'type', m.type,
        'bodyText', m.body_text,
        'transcript', m.transcript,
        'createdAt', m.created_at
      )
      from ${schema.message} m
      where m.conversation_id = "conversation"."id"
      order by m.created_at desc, m.id desc
      limit 1
    )`;
    const customerName = sql<string | null>`(
      select c.name
      from ${schema.customer} c
      where c.phone_e164 = "conversation"."phone_e164"
      limit 1
    )`;

    const rows = await database
      .select({ ...getTableColumns(schema.conversation), lastMessage, customerName })
      .from(schema.conversation)
      .orderBy(desc(schema.conversation.lastInboundAt));
    return reply.code(200).send(rows);
  });

  app.get("/admin/conversations/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const customerName = sql<string | null>`(
      select c.name
      from ${schema.customer} c
      where c.phone_e164 = "conversation"."phone_e164"
      limit 1
    )`;
    const convRows = await database
      .select({ ...getTableColumns(schema.conversation), customerName })
      .from(schema.conversation)
      .where(eq(schema.conversation.id, id))
      .limit(1);
    if (convRows.length === 0) {
      return reply.code(404).send({ error: "Conversación no encontrada." });
    }
    const messages = await database
      .select()
      .from(schema.message)
      .where(eq(schema.message.conversationId, id))
      .orderBy(schema.message.createdAt);
    return reply.code(200).send({ ...convRows[0], messages });
  });

  app.post("/admin/conversations/:id/resolve", async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await database
      .update(schema.conversation)
      .set({ state: "CLOSED", updatedAt: new Date() })
      .where(eq(schema.conversation.id, id))
      .returning();
    if (rows.length === 0) {
      return reply.code(404).send({ error: "Conversación no encontrada." });
    }
    return reply.code(200).send({ ok: true });
  });

  app.post("/admin/conversations/:id/reply", async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = z.object({ text: z.string().min(1) }).safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: "Texto requerido." });
    }
    const convRows = await database
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, id))
      .limit(1);
    const conversation = convRows[0];
    if (!conversation) {
      return reply.code(404).send({ error: "Conversación no encontrada." });
    }
    const channel = (app as FastifyInstance & { whatsappChannel?: WhatsAppChannel })
      .whatsappChannel;
    if (!channel) {
      return reply.code(503).send({ error: "WhatsApp no está configurado." });
    }

    try {
      const waMessageId = await channel.sendText(conversation.phoneE164, body.data.text);
      await persistWhatsAppOutboundMessage(
        database,
        conversation.phoneE164,
        waMessageId,
        body.data.text,
      );
      return reply.code(200).send({ ok: true, waMessageId });
    } catch {
      return reply
        .code(502)
        .send({ error: "No se pudo enviar el mensaje por WhatsApp. Intentá nuevamente." });
    }
  });
}
