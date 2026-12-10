import { describe, expect, it } from "vitest";
import type { Conversation } from "../src/api/types.js";
import {
  filterConversations,
  getConversationContext,
  getConversationHeader,
  getConversationOrderSummary,
  getConversationPreview,
  getConversationRailTimestamp,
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

  it("matches customer names case-insensitively", () => {
    const named = { ...conversation, id: "conv-b", customerName: "Cristian Pérez" };

    expect(filterConversations([conversation, named], "pérez")).toEqual([named]);
  });
});

describe("getConversationPreview", () => {
  it("uses the last message text from the list response", () => {
    expect(
      getConversationPreview({
        ...conversation,
        lastMessage: {
          id: "message-preview",
          direction: "OUTBOUND",
          type: "TEXT",
          bodyText: "No entendí qué productos querés.",
          transcript: null,
          createdAt: "2026-03-10T12:40:00.000Z",
        },
      }),
    ).toBe("No entendí qué productos querés.");
  });

  it("falls back to the transcript and to an honest empty state", () => {
    expect(
      getConversationPreview({
        ...conversation,
        lastMessage: {
          id: "message-audio",
          direction: "INBOUND",
          type: "AUDIO",
          bodyText: null,
          transcript: "Dos pepinos",
          createdAt: "2026-03-10T12:41:00.000Z",
        },
      }),
    ).toBe("Dos pepinos");
    expect(getConversationPreview(conversation)).toBe("Sin mensajes");
  });
});

describe("getConversationHeader", () => {
  it("shows the customer name, phone and branch when available", () => {
    expect(
      getConversationHeader(
        { ...conversation, customerName: " Cristian " },
        { branchName: "La Verdu - Sucursal Centro" },
      ),
    ).toEqual({
      title: "Cristian",
      detail: "+5491162041188 · La Verdu - Sucursal Centro",
    });
  });

  it("falls back to staff name and then to the phone number", () => {
    expect(getConversationHeader(conversation, { staffName: "Vendedora" })).toEqual({
      title: "Vendedora",
      detail: "+5491162041188",
    });
    expect(getConversationHeader(conversation)).toEqual({
      title: "+5491162041188",
      detail: null,
    });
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

describe("getConversationRailTimestamp", () => {
  it("uses a newer outbound message preview instead of the last inbound timestamp", () => {
    expect(
      getConversationRailTimestamp({
        ...conversation,
        lastMessage: {
          id: "message-outbound",
          direction: "OUTBOUND",
          type: "TEXT",
          bodyText: "Ya lo derivé con el personal.",
          transcript: null,
          createdAt: "2026-03-10T12:40:00.000Z",
        },
      }),
    ).toBe("2026-03-10T12:40:00.000Z");
  });

  it("keeps the last inbound timestamp when it is newer or there is no preview", () => {
    expect(
      getConversationRailTimestamp({
        ...conversation,
        lastMessage: {
          id: "message-older",
          direction: "INBOUND",
          type: "TEXT",
          bodyText: "Mensaje anterior",
          transcript: null,
          createdAt: "2026-03-10T12:35:00.000Z",
        },
      }),
    ).toBe(conversation.lastInboundAt);
    expect(getConversationRailTimestamp(conversation)).toBe(conversation.lastInboundAt);
  });
});

describe("getConversationOrderSummary", () => {
  it("exposes the cached order number, status, branch and address", () => {
    expect(
      getConversationOrderSummary(
        {
          orderNumber: 128,
          status: "CONFIRMED",
          deliveryAddressSnapshot: "  Av. Siempre Viva 742  ",
        },
        { branchName: "La Verdu - Sucursal Centro" },
      ),
    ).toEqual({
      orderNumber: 128,
      status: "Confirmado",
      branchName: "La Verdu - Sucursal Centro",
      address: "Av. Siempre Viva 742",
    });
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
