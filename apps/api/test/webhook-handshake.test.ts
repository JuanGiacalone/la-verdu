import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerWhatsAppWebhook, type WebhookDeps } from "../src/webhooks/whatsapp.js";

// Meta's callback verification: a GET carrying hub.mode, hub.verify_token and
// hub.challenge. On success the body must be the raw challenge and the
// content type must be text/plain, because Meta compares the body verbatim.
// On any mismatch it must not echo the challenge.

const VERIFY_TOKEN = "verify-token-value";

function deps(overrides: Partial<WebhookDeps> = {}): WebhookDeps {
  return {
    database: {} as WebhookDeps["database"],
    channel: {} as WebhookDeps["channel"],
    appSecret: "app-secret-value",
    verifyToken: VERIFY_TOKEN,
    onMessage: async () => {},
    ...overrides,
  };
}

function handshakeUrl(params: Record<string, string>): string {
  const query = new URLSearchParams(params).toString();
  return `/webhooks/whatsapp?${query}`;
}

describe("whatsapp webhook handshake", () => {
  let app!: FastifyInstance;

  beforeEach(async () => {
    app = Fastify();
    registerWhatsAppWebhook(app, deps());
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("returns the raw challenge as text/plain when the token matches", async () => {
    const response = await app.inject({
      method: "GET",
      url: handshakeUrl({
        "hub.mode": "subscribe",
        "hub.verify_token": VERIFY_TOKEN,
        "hub.challenge": "12345",
      }),
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.body).toBe("12345");
  });

  it("returns the challenge verbatim, not wrapped or quoted", async () => {
    const challenge = "1158201444";
    const response = await app.inject({
      method: "GET",
      url: handshakeUrl({
        "hub.mode": "subscribe",
        "hub.verify_token": VERIFY_TOKEN,
        "hub.challenge": challenge,
      }),
    });

    expect(response.body).toBe(challenge);
    expect(response.body).not.toContain("{");
    expect(response.body).not.toContain('"');
  });

  it("rejects a wrong token without echoing the challenge", async () => {
    const response = await app.inject({
      method: "GET",
      url: handshakeUrl({
        "hub.mode": "subscribe",
        "hub.verify_token": "wrong-token",
        "hub.challenge": "12345",
      }),
    });

    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain("12345");
  });

  it("rejects a token that differs only by trailing whitespace", async () => {
    const response = await app.inject({
      method: "GET",
      url: handshakeUrl({
        "hub.mode": "subscribe",
        "hub.verify_token": `${VERIFY_TOKEN} `,
        "hub.challenge": "12345",
      }),
    });

    expect(response.statusCode).toBe(403);
  });

  it("rejects a missing challenge even with the right token", async () => {
    const response = await app.inject({
      method: "GET",
      url: handshakeUrl({
        "hub.mode": "subscribe",
        "hub.verify_token": VERIFY_TOKEN,
      }),
    });

    expect(response.statusCode).toBe(403);
  });

  it("rejects a mode other than subscribe", async () => {
    const response = await app.inject({
      method: "GET",
      url: handshakeUrl({
        "hub.mode": "unsubscribe",
        "hub.verify_token": VERIFY_TOKEN,
        "hub.challenge": "12345",
      }),
    });

    expect(response.statusCode).toBe(403);
  });

  it("never accepts the handshake when the configured token is empty", async () => {
    // Regression for the live failure: an unset WHATSAPP_VERIFY_TOKEN defaults
    // to "" and the handshake then answers 403 forever with no explanation.
    // Whatever the fix, an empty configured token must not validate.
    const emptyApp = Fastify();
    registerWhatsAppWebhook(emptyApp, deps({ verifyToken: "" }));
    await emptyApp.ready();

    const response = await emptyApp.inject({
      method: "GET",
      url: handshakeUrl({
        "hub.mode": "subscribe",
        "hub.verify_token": "",
        "hub.challenge": "12345",
      }),
    });

    expect(response.statusCode).toBe(403);
    await emptyApp.close();
  });
});
