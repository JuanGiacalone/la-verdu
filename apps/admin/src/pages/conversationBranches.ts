import type { Conversation, Customer, Order, Staff } from "../api/types.js";

type ConversationBranchInput = Pick<Conversation, "draftOrderId" | "contextJson">;

export interface BranchResolutionInput {
  readonly conversation: ConversationBranchInput;
  readonly order?: Order | null;
  readonly customer?: Pick<Customer, "preferredBranchId"> | null;
  readonly staff?: Pick<Staff, "branchIds"> | null;
}

/** Finds the order whose branch can qualify a conversation, without inventing one. */
export function getConversationOrderId(conversation: ConversationBranchInput): string | null {
  if (conversation.draftOrderId) return conversation.draftOrderId;
  if (!conversation.contextJson || typeof conversation.contextJson !== "object") return null;

  const context = conversation.contextJson as Record<string, unknown>;
  const orderId = context.pendingOrderId ?? context.modifyingOrderId;
  return typeof orderId === "string" && orderId ? orderId : null;
}

/** Resolves the best available branch, returning null when the data is ambiguous or absent. */
export function resolveConversationBranchId(input: BranchResolutionInput): string | null {
  const orderBranch = input.order?.fulfillingBranchId ?? input.order?.preferredBranchId;
  if (orderBranch) return orderBranch;
  if (input.customer?.preferredBranchId) return input.customer.preferredBranchId;

  const branchIds = input.staff?.branchIds ?? [];
  return branchIds.length === 1 ? (branchIds[0] ?? null) : null;
}

export function filterConversationsByBranch<T extends Conversation>(
  conversations: readonly T[],
  filter: string,
  resolvedBranches: ReadonlyMap<string, string | null>,
): T[] {
  if (filter === "all") return [...conversations];
  return conversations.filter((conversation) => {
    const branchId = resolvedBranches.get(conversation.id) ?? null;
    return filter === "unknown" ? branchId === null : branchId === filter;
  });
}
