import type { Conversation } from "../api/types.js";

export interface ConversationMessage {
  id: string;
  direction: string;
  type: string;
  bodyText: string | null;
  transcript: string | null;
  createdAt: string;
}

export interface ConversationDetail extends Conversation {
  messages: ConversationMessage[];
}

export function actorTypeLabel(actorType: Conversation["actorType"]): string {
  return actorType === "STAFF" ? "Personal" : "Cliente";
}

export function conversationStateLabel(state: Conversation["state"]): string {
  if (state === "ESCALATED") return "Escalada";
  if (state === "CLOSED") return "Cerrada";
  return "Bot";
}

export function filterConversations<T extends Conversation>(
  conversations: T[],
  query: string,
): T[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return conversations;

  return conversations.filter((conversation) => {
    const searchableText = [
      conversation.phoneE164,
      actorTypeLabel(conversation.actorType),
      conversationStateLabel(conversation.state),
    ]
      .join(" ")
      .toLowerCase();
    return searchableText.includes(normalizedQuery);
  });
}

export function getMessageText(
  message: Pick<ConversationMessage, "bodyText" | "transcript">,
): string {
  return message.bodyText ?? message.transcript ?? "Mensaje sin texto disponible.";
}

export function getConversationContext(conversation: ConversationDetail) {
  const lastMessage = conversation.messages.at(-1) ?? null;

  return {
    actorLabel: actorTypeLabel(conversation.actorType),
    stateLabel: conversationStateLabel(conversation.state),
    lastMessageLabel: "Último mensaje",
    lastMessageAt: lastMessage?.createdAt ?? null,
    lastMessageText: lastMessage ? getMessageText(lastMessage) : null,
    orderAvailability: conversation.draftOrderId
      ? "Hay un borrador asociado. El detalle del pedido no está disponible en esta vista."
      : "No hay información de pedidos disponible en esta vista.",
    noteAvailability: "No hay notas internas disponibles.",
  };
}
