import { afterEach, describe, expect, it, vi } from "vitest";
import { createWhatsAppChannel, type WhatsAppChannel } from "../../src/channels/whatsapp.js";

function channel(): WhatsAppChannel {
  return createWhatsAppChannel({
    accessToken: "test-token",
    phoneNumberId: "phone-number-id",
    apiVersion: "v22.0",
    appSecret: "test-app-secret",
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WhatsApp outbound failures", () => {
  it("reports a rejected send as a request-stage WhatsApp error", async () => {
    const cause = new TypeError("fetch failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));

    await expect(channel().sendText("+5491100000002", "hola")).rejects.toMatchObject({
      name: "WhatsAppCallError",
      operation: "sendText",
      stage: "request",
      cause,
    });
  });

  it("reports a failed error-body read as a response-stage WhatsApp error", async () => {
    const cause = new TypeError("body stream failed");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => {
          throw cause;
        },
      }),
    );

    await expect(channel().sendText("+5491100000002", "hola")).rejects.toMatchObject({
      name: "WhatsAppCallError",
      operation: "sendText",
      stage: "response",
      cause,
    });
  });

  it("reports a null success payload as a parse-stage WhatsApp error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => null }));

    await expect(channel().sendText("+5491100000002", "hola")).rejects.toMatchObject({
      name: "WhatsAppCallError",
      operation: "sendText",
      stage: "parse",
    });
  });

  it("still returns the provider message id for a normal send", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ messages: [{ id: "wamid.ok-1" }] }),
      }),
    );

    await expect(channel().sendText("+5491100000002", "hola")).resolves.toBe("wamid.ok-1");
  });

  it("preserves existing text and template HTTP error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 429, text: async () => "provider body" }),
    );
    await expect(channel().sendText("+5491100000002", "hola")).rejects.toMatchObject({
      message: "WhatsApp sendText failed: 429 provider body",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 400, text: async () => "provider body" }),
    );
    await expect(channel().sendTemplate("+5491100000002", "order", "es")).rejects.toMatchObject({
      message: "WhatsApp sendTemplate failed: 400 provider body",
    });
  });
});
