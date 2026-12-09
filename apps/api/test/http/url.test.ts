import { describe, expect, it } from "vitest";
import { joinUrl } from "../../src/http/url.js";

describe("joinUrl", () => {
  it("removes duplicate slashes between a base URL and a path", () => {
    expect(joinUrl("https://llm.test/openai/", "/chat/completions")).toBe(
      "https://llm.test/openai/chat/completions",
    );
    expect(joinUrl("https://llm.test/openai", "chat/completions")).toBe(
      "https://llm.test/openai/chat/completions",
    );
    expect(joinUrl("https://llm.test/openai///", "//chat/completions")).toBe(
      "https://llm.test/openai/chat/completions",
    );
  });
});
