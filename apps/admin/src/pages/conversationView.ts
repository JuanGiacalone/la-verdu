import type { Conversation, Order } from "../api/types.js";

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
      conversation.customerName ?? "",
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

export function getConversationPreview(conversation: Conversation): string {
  return conversation.lastMessage ? getMessageText(conversation.lastMessage) : "Sin mensajes";
}

export function getConversationRailTimestamp(conversation: Conversation): string | null {
  const previewTimestamp = conversation.lastMessage?.createdAt;
  if (!previewTimestamp) return conversation.lastInboundAt;
  if (!conversation.lastInboundAt) return previewTimestamp;

  const previewTime = Date.parse(previewTimestamp);
  const inboundTime = Date.parse(conversation.lastInboundAt);
  if (!Number.isNaN(previewTime) && (Number.isNaN(inboundTime) || previewTime > inboundTime)) {
    return previewTimestamp;
  }
  return conversation.lastInboundAt;
}

export function getConversationOrderSummary(
  order: Pick<Order, "orderNumber" | "status" | "deliveryAddressSnapshot">,
  options: { branchName?: string | null } = {},
) {
  const statusLabels: Record<Order["status"], string> = {
    DRAFT: "Borrador",
    CONFIRMED: "Confirmado",
    CANCELLED: "Cancelado",
  };

  return {
    orderNumber: order.orderNumber,
    status: statusLabels[order.status],
    branchName: options.branchName?.trim() || "—",
    address: order.deliveryAddressSnapshot?.trim() || "—",
  };
}

export function getConversationHeader(
  conversation: Conversation,
  options: { staffName?: string | null; branchName?: string | null } = {},
): { title: string; detail: string | null } {
  const name = conversation.customerName?.trim() || options.staffName?.trim() || "";
  const title = name || conversation.phoneE164;
  const detailParts = [name ? conversation.phoneE164 : null, options.branchName?.trim() || null]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  return { title, detail: detailParts || null };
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
