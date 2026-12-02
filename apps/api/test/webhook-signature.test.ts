import { createHmac } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerWhatsAppWebhook, type WebhookDeps } from "../src/webhooks/whatsapp.js";

// Meta signs the exact bytes it posts. The handler used to verify against
// JSON.stringify(request.body), which is not the same bytes whenever the
// payload carries whitespace, different key order or escaped characters, so
// valid deliveries were rejected with a 403.

const APP_SECRET = "app-secret-value";

// Deliberately NOT the canonical form: newlines, indentation and a space
// before a colon. JSON.stringify of the parsed object can never reproduce it.
const RAW_BODY = `{
  "object": "whatsapp_business_account",
  "entry": []
}`;

function sign(body: string | Buffer, secret = APP_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function deps(overrides: Partial<WebhookDeps> = {}): WebhookDeps {
  return {
    database: {} as WebhookDeps["database"],
    channel: {} as WebhookDeps["channel"],
    appSecret: APP_SECRET,
    verifyToken: "verify-token-value",
    onMessage: async () => {},
    ...overrides,
  };
}

describe("whatsapp webhook POST signature", () => {
  let app!: FastifyInstance;

  beforeEach(async () => {
    app = Fastify();
    registerWhatsAppWebhook(app, deps());
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (body: string, signature?: string) =>
    app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      headers: {
        "content-type": "application/json",
        ...(signature === undefined ? {} : { "x-hub-signature-256": signature }),
      },
      payload: body,
    });

  it("accepts a payload signed over the exact bytes received", async () => {
    const response = await post(RAW_BODY, sign(RAW_BODY));

    expect(response.statusCode).toBe(200);
  });

  it("rejects a signature computed over the re-serialized body", async () => {
    // This is the regression: the previous implementation compared against
    // JSON.stringify(parsed), so the same delivery produced exactly this.
    const canonical = JSON.stringify(JSON.parse(RAW_BODY));
    const response = await post(RAW_BODY, sign(canonical));

    expect(response.statusCode).toBe(403);
  });

  it("rejects a signature made with the wrong secret", async () => {
    const response = await post(RAW_BODY, sign(RAW_BODY, "not-the-app-secret"));

    expect(response.statusCode).toBe(403);
  });

  it("rejects a request with no signature header", async () => {
    const response = await post(RAW_BODY);

    expect(response.statusCode).toBe(403);
  });

  it("rejects a signature that is not sha256-prefixed", async () => {
    const response = await post(RAW_BODY, sign(RAW_BODY).replace("sha256=", ""));

    expect(response.statusCode).toBe(403);
  });

  it("accepts a compact payload signed over its exact bytes", async () => {
    const compact = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const response = await post(compact, sign(compact));

    expect(response.statusCode).toBe(200);
  });

  it("verifies multibyte content by bytes, not characters", async () => {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [],
      note: "ñandú 🥬",
    });
    const response = await post(body, sign(Buffer.from(body, "utf8")));

    expect(response.statusCode).toBe(200);
  });
});
