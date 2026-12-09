import { describe, expect, it } from "vitest";
import { selectConversation } from "../src/pages/conversationSelection.js";

describe("selectConversation", () => {
  it("replaces the open chat with the fetched detail for a different id", () => {
    const current = { id: "conv-a", phoneE164: "+5491100000001" };
    const detail = { id: "conv-b", phoneE164: "+5491100000002" };

    expect(selectConversation(current, detail)).toBe(detail);
  });

  it("opens the fetched detail when no chat was selected", () => {
    const detail = { id: "conv-b", phoneE164: "+5491100000002" };

    expect(selectConversation(null, detail)).toBe(detail);
  });

  it("keeps the current chat when a stale detail response arrives", () => {
    const current = { id: "conv-b", phoneE164: "+5491100000002" };
    const staleDetail = { id: "conv-a", phoneE164: "+5491100000001" };

    expect(selectConversation(current, staleDetail, "conv-c")).toBe(current);
  });
});
