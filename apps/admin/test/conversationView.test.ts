import { describe, expect, it } from "vitest";
import type { Conversation } from "../src/api/types.js";
import {
  filterConversations,
  getConversationContext,
  getMessageText,
} from "../src/pages/conversationView.js";

const conversation: Conversation = {
  id: "conv-a",
  phoneE164: "+5491162041188",
  actorType: "CUSTOMER",
  state: "ESCALATED",
  draftOrderId: null,
  contextJson: null,
  lastInboundAt: "2026-03-10T12:38:00.000Z",
  createdAt: "2026-03-10T12:30:00.000Z",
  updatedAt: "2026-03-10T12:38:00.000Z",
};

describe("filterConversations", () => {
  it("matches a trimmed phone query without changing the source order", () => {
    const other = { ...conversation, id: "conv-b", phoneE164: "+5491127559034" };
    const conversations = [conversation, other];

    expect(filterConversations(conversations, "  620411  ")).toEqual([conversation]);
    expect(conversations).toEqual([conversation, other]);
  });

  it("matches readable state labels and returns everything for an empty query", () => {
    const closed = { ...conversation, id: "conv-b", state: "CLOSED" as const };

    expect(filterConversations([conversation, closed], "escalada")).toEqual([conversation]);
    expect(filterConversations([conversation, closed], "  ")).toEqual([conversation, closed]);
  });
});

describe("conversation context view model", () => {
  it("uses the last message and the required Spanish labels", () => {
    const detail = {
      ...conversation,
      messages: [
        {
          id: "message-1",
          direction: "INBOUND",
          type: "TEXT",
          bodyText: "¿Tenés tomate?",
          transcript: null,
          createdAt: "2026-03-10T12:38:00.000Z",
        },
        {
          id: "message-2",
          direction: "OUTBOUND",
          type: "TEXT",
          bodyText: "Sí, llegó hoy.",
          transcript: null,
          createdAt: "2026-03-10T12:40:00.000Z",
        },
      ],
    };

    expect(getConversationContext(detail)).toEqual({
      actorLabel: "Cliente",
      stateLabel: "Escalada",
      lastMessageLabel: "Último mensaje",
      lastMessageAt: "2026-03-10T12:40:00.000Z",
      lastMessageText: "Sí, llegó hoy.",
      orderAvailability: "No hay información de pedidos disponible en esta vista.",
      noteAvailability: "No hay notas internas disponibles.",
    });
  });

  it("represents closed staff conversations without messages honestly", () => {
    const context = getConversationContext({
      ...conversation,
      actorType: "STAFF",
      state: "CLOSED",
      draftOrderId: "order-draft",
      messages: [],
    });

    expect(context.actorLabel).toBe("Personal");
    expect(context.stateLabel).toBe("Cerrada");
    expect(context.lastMessageLabel).toBe("Último mensaje");
    expect(context.lastMessageAt).toBeNull();
    expect(context.lastMessageText).toBeNull();
    expect(context.orderAvailability).toBe(
      "Hay un borrador asociado. El detalle del pedido no está disponible en esta vista.",
    );
  });
});

describe("getMessageText", () => {
  it("falls back to a transcript and then an unavailable state", () => {
    expect(getMessageText({ bodyText: null, transcript: "Audio transcrito" })).toBe(
      "Audio transcrito",
    );
    expect(getMessageText({ bodyText: null, transcript: null })).toBe(
      "Mensaje sin texto disponible.",
    );
  });
});
