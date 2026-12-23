import { afterEach, describe, expect, it, vi } from "vitest";
import { geminiGenerate } from "../../src/llm/gemini.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("geminiGenerate", () => {
  it("reports a transport failure as a request-stage Gemini error", async () => {
    const cause = new TypeError("fetch failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));

    await expect(
      geminiGenerate("secret-key", "gemini-3.5-flash-lite", "prompt", [{ text: "hola" }]),
    ).rejects.toMatchObject({
      name: "GeminiCallError",
      stage: "request",
      cause,
    });
  });

  it("reports malformed content parts as a parse-stage Gemini error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: {} } }] }),
      }),
    );

    await expect(
      geminiGenerate("secret-key", "gemini-3.5-flash-lite", "prompt", [{ text: "hola" }]),
    ).rejects.toMatchObject({
      name: "GeminiCallError",
      stage: "parse",
    });
  });

  it("defaults to the high thinking level in the generation config", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await geminiGenerate("secret-key", "gemini-3.5-flash-lite", "prompt", [{ text: "hola" }]);

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(request.body as string) as {
      generationConfig: { thinking_level: string };
    };
    expect(body.generationConfig.thinking_level).toBe("high");
  });

  it("sends the requested thinking level in the generation config", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await geminiGenerate("secret-key", "gemini-3.5-flash-lite", "prompt", [{ text: "hola" }], {
      thinkingLevel: "xhigh",
    });

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(request.body as string) as {
      generationConfig: { thinking_level: string };
    };
    expect(body.generationConfig.thinking_level).toBe("xhigh");
  });

  it("still returns text from a well-formed response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "uno" }, { text: "dos" }] } }],
        }),
      }),
    );

    await expect(
      geminiGenerate("secret-key", "gemini-3.5-flash-lite", "prompt", [{ text: "hola" }]),
    ).resolves.toBe("unodos");
  });
});
