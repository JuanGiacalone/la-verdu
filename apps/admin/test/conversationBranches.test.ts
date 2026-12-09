import { describe, expect, it } from "vitest";
import type { Conversation, Customer, Order, Staff } from "../src/api/types.js";
import {
  filterConversationsByBranch,
  getConversationOrderId,
  resolveConversationBranchId,
} from "../src/pages/conversationBranches.js";

function conversation(id: string, contextJson: unknown = {}): Conversation {
  return {
    id,
    phoneE164: `+5491100000${id}`,
    actorType: "CUSTOMER",
    state: "BOT",
    draftOrderId: null,
    contextJson,
    lastInboundAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("conversation branch resolution", () => {
  it("uses a pending order branch before customer or staff preferences", () => {
    const item = conversation("1", { pendingOrderId: "order-1" });

    expect(getConversationOrderId(item)).toBe("order-1");
    expect(
      resolveConversationBranchId({
        conversation: item,
        order: {
          preferredBranchId: "norte",
          fulfillingBranchId: "centro",
        } as Order,
        customer: { preferredBranchId: "norte" } as Customer,
        staff: { branchIds: ["norte"] } as Staff,
      }),
    ).toBe("centro");
  });

  it("falls back to a customer preference or one unambiguous staff branch", () => {
    const item = conversation("2");

    expect(
      resolveConversationBranchId({
        conversation: item,
        customer: { preferredBranchId: "centro" } as Customer,
      }),
    ).toBe("centro");
    expect(
      resolveConversationBranchId({
        conversation: item,
        staff: { branchIds: ["norte"] } as Staff,
      }),
    ).toBe("norte");
    expect(
      resolveConversationBranchId({
        conversation: item,
        staff: { branchIds: ["norte", "centro"] } as Staff,
      }),
    ).toBeNull();
  });

  it("filters conversations by all, a branch, and the unknown group", () => {
    const items = [conversation("a"), conversation("b"), conversation("c")];
    const resolved = new Map<string, string | null>([
      ["a", "centro"],
      ["b", null],
      ["c", "norte"],
    ]);
    const ids = (filter: string) =>
      filterConversationsByBranch(items, filter, resolved).map((item) => item.id);

    expect(ids("all")).toEqual(["a", "b", "c"]);
    expect(ids("centro")).toEqual(["a"]);
    expect(ids("unknown")).toEqual(["b"]);
  });
});
