import { describe, expect, it, vi } from "vitest";
import { startConversationPolling } from "../src/pages/conversationPolling.js";

describe("startConversationPolling", () => {
  it("refreshes immediately and every 10 seconds, and cleans up its timer", () => {
    let tick: (() => void) | undefined;
    const refresh = vi.fn();
    const clearInterval = vi.fn();
    const scheduler = {
      setInterval: vi.fn((callback: () => void) => {
        tick = callback;
        return 42;
      }),
      clearInterval,
    } as unknown as Pick<Window, "setInterval" | "clearInterval">;

    const stop = startConversationPolling(refresh, scheduler);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(scheduler.setInterval).toHaveBeenCalledWith(expect.any(Function), 10_000);
    tick?.();
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
    expect(clearInterval).toHaveBeenCalledWith(42);
  });
});
