import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { parseCustomerOrder } from "../../src/orders/parser.js";

interface MockProduct {
  readonly officialName: string;
  readonly unit: "KG" | "UNIT" | "BUNCH";
}

function createParserDatabase(products: readonly MockProduct[], agentNotes: string | null) {
  const diagnosticValues = vi.fn().mockResolvedValue(undefined);
  const database = {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => {
        if (table === schema.business) {
          return { limit: vi.fn().mockResolvedValue([{ agentNotes }]) };
        }
        return { where: vi.fn().mockResolvedValue(products) };
      }),
    })),
    insert: vi.fn(() => ({ values: diagnosticValues })),
  } as unknown as Database;

  return { database, diagnosticValues };
}

function successfulFetch(content: unknown) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => ({ choices: [{ message: { content: JSON.stringify(content) } }] }),
    text: async () => JSON.stringify(content),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseCustomerOrder", () => {
  it("instructs the model to treat countable products as units", async () => {
    const { database } = createParserDatabase([{ officialName: "Pepino", unit: "UNIT" }], null);
    const fetchMock = successfulFetch({
      items: [{ productName: "Pepino", quantity: 2, unit: "UNIT" }],
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await parseCustomerOrder(
      "http://llm.test",
      "",
      "model-test",
      "dos pepinos",
      database,
    );

    expect(result.items).toEqual([{ productName: "Pepino", quantity: 2, unit: "UNIT" }]);
    const request = fetchMock.mock.calls[0]?.[1] as { body: string };
    const prompt = (JSON.parse(request.body) as { messages: Array<{ content: string }> })
      .messages[0]?.content;
    expect(prompt).toContain('"un tomate" -> quantity 1, unit "UNIT"');
    expect(prompt).toContain('"dos pepinos" -> quantity 2, unit "UNIT"');
    expect(prompt).toContain('"un atado" -> unit "UNIT"');
    expect(prompt).toContain('"un poco de X" -> quantity 1, unit "UNIT"');
  });

  it("defaults to units unless the message says k or kg, even when the catalog says KG", async () => {
    const { database } = createParserDatabase(
      [
        { officialName: "Lechuga Repollada", unit: "KG" },
        { officialName: "Papa", unit: "KG" },
      ],
      null,
    );
    const fetchMock = successfulFetch({
      items: [
        { productName: "Lechuga Repollada", quantity: 2, unit: "KG" },
        { productName: "Papa", quantity: 1, unit: "KG" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await parseCustomerOrder(
      "http://llm.test",
      "",
      "model-test",
      "2 lechugas repolladas, papa 1kg",
      database,
    );

    expect(result.items).toEqual([
      { productName: "Lechuga Repollada", quantity: 2, unit: "UNIT" },
      { productName: "Papa", quantity: 1, unit: "KG" },
    ]);
  });

  it("keeps 'un kilo de papa' as kg and treats atado and docena as units", async () => {
    const { database } = createParserDatabase(
      [
        { officialName: "Papa", unit: "KG" },
        { officialName: "Acelga", unit: "UNIT" },
        { officialName: "Tomate perita", unit: "KG" },
      ],
      null,
    );
    vi.stubGlobal(
      "fetch",
      successfulFetch({
        items: [
          { productName: "Papa", quantity: 1, unit: "KG" },
          { productName: "Acelga", quantity: 1, unit: "BUNCH" },
          { productName: "Tomate perita", quantity: 12, unit: "BUNCH" },
        ],
      }),
    );

    const result = await parseCustomerOrder(
      "http://llm.test",
      "",
      "model-test",
      "un kilo de papa, un atado de acelga y una docena de tomates",
      database,
    );

    expect(result.items).toEqual([
      { productName: "Papa", quantity: 1, unit: "KG" },
      { productName: "Acelga", quantity: 1, unit: "UNIT" },
      { productName: "Tomate perita", quantity: 12, unit: "UNIT" },
    ]);
  });

  it("maps 'un poco de verdurita' to one unit of Verdura P/Sopa", async () => {
    const { database } = createParserDatabase(
      [{ officialName: "Verdura P/Sopa", unit: "KG" }],
      null,
    );
    vi.stubGlobal(
      "fetch",
      successfulFetch({
        items: [{ productName: "verdurita", quantity: 3, unit: "KG" }],
      }),
    );

    const result = await parseCustomerOrder(
      "http://llm.test",
      "",
      "model-test",
      "un poco de verdurita",
      database,
    );

    expect(result.items).toEqual([{ productName: "Verdura P/Sopa", quantity: 1, unit: "UNIT" }]);
  });

  it("includes bounded business guidance while preserving catalog and current-message behavior", async () => {
    const guidance = "Usá ejemplos revisados y confirmá siempre la cantidad.";
    const { database, diagnosticValues } = createParserDatabase(
      [{ officialName: "Tomate perita", unit: "KG" }],
      guidance,
    );
    const fetchMock = successfulFetch({
      items: [
        { productName: "Tomate perita", quantity: 2, unit: "KG" },
        { productName: "Producto inexistente", quantity: 1, unit: "UNIT" },
      ],
      fulfillment: "PICKUP",
      pickupTime: "18:00",
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await parseCustomerOrder(
      "http://llm.test",
      "secret-key",
      "model-test",
      "Quiero dos kilos de tomate",
      database,
    );

    expect(result).toEqual({
      items: [{ productName: "Tomate perita", quantity: 2, unit: "KG" }],
      fulfillment: "PICKUP",
      pickupTime: "18:00",
      deliveryAddress: undefined,
      notes: undefined,
    });
    const request = fetchMock.mock.calls[0]?.[1] as { body: string };
    const body = JSON.parse(request.body) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[0]?.content).toContain("Tomate perita (KG)");
    expect(body.messages[0]?.content).toContain(guidance);
    expect(body.messages[1]).toEqual({
      role: "user",
      content: "Quiero dos kilos de tomate",
    });
    expect(diagnosticValues).toHaveBeenCalledWith({
      actor: "application:ai",
      action: "AI_PARSE_SUCCESS",
      entity: "order_parser",
      entityId: undefined,
      afterJson: {
        model: "model-test",
        itemCount: 1,
        fulfillment: "PICKUP",
        hasPickupTime: true,
        hasDeliveryAddress: false,
        hasNotes: false,
        output: {
          items: [{ productName: "Tomate perita", quantity: 2, unit: "KG" }],
          fulfillment: "PICKUP",
          pickupTime: "18:00",
          deliveryAddress: undefined,
          notes: undefined,
        },
      },
    });
    const diagnostic = JSON.stringify(diagnosticValues.mock.calls[0]?.[0]);
    expect(diagnostic).not.toContain("secret-key");
    expect(diagnostic).not.toContain("Quiero dos kilos de tomate");
  });

  it("bounds agentNotes and omits the guidance section when notes are empty", async () => {
    const longNotes = "x".repeat(5000);
    const bounded = createParserDatabase(
      [{ officialName: "Lechuga crespa", unit: "UNIT" }],
      longNotes,
    );
    const boundedFetch = successfulFetch({ items: [] });
    vi.stubGlobal("fetch", boundedFetch);
    await parseCustomerOrder("http://llm.test", "", "model-test", "nada", bounded.database);
    const boundedRequest = boundedFetch.mock.calls[0]?.[1] as { body: string };
    const boundedPrompt = (
      JSON.parse(boundedRequest.body) as { messages: Array<{ content: string }> }
    ).messages[0]?.content;
    expect(boundedPrompt).toContain("x".repeat(4000));
    expect(boundedPrompt).not.toContain("x".repeat(4001));

    const empty = createParserDatabase([], null);
    const emptyFetch = successfulFetch({ items: [] });
    vi.stubGlobal("fetch", emptyFetch);
    await parseCustomerOrder("http://llm.test", "", "model-test", "mensaje actual", empty.database);
    const emptyRequest = emptyFetch.mock.calls[0]?.[1] as { body: string };
    const emptyPrompt = (JSON.parse(emptyRequest.body) as { messages: Array<{ content: string }> })
      .messages[0]?.content;
    expect(emptyPrompt).not.toContain("Guía de respuesta");
    expect(emptyPrompt).not.toContain("undefined");
  });

  it("records a safe structured error without raw provider or authorization data", async () => {
    const { database, diagnosticValues } = createParserDatabase([], null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Unavailable",
        text: async () => "Bearer raw-authorization and provider details",
      }),
    );

    await expect(
      parseCustomerOrder(
        "http://llm.test",
        "secret-key",
        "model-test",
        "mensaje privado",
        database,
      ),
    ).rejects.toThrow("LLM failed: 503");

    expect(diagnosticValues).toHaveBeenCalledWith({
      actor: "application:ai",
      action: "AI_PARSE_ERROR",
      entity: "order_parser",
      entityId: undefined,
      afterJson: {
        model: "model-test",
        stage: "response",
        status: 503,
        errorName: "Error",
      },
    });
    const diagnostic = JSON.stringify(diagnosticValues.mock.calls[0]?.[0]);
    expect(diagnostic).not.toContain("raw-authorization");
    expect(diagnostic).not.toContain("secret-key");
    expect(diagnostic).not.toContain("mensaje privado");
  });

  it("records an audio transport failure with its underlying cause", async () => {
    const { database, diagnosticValues } = createParserDatabase([], null);
    const cause = new TypeError("fetch failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));

    await expect(
      parseCustomerOrder(
        "http://llm.test",
        "secret-key",
        "model-test",
        "mensaje privado",
        database,
        Buffer.from("audio"),
        "audio/ogg",
      ),
    ).rejects.toMatchObject({ name: "GeminiCallError", stage: "request", cause });

    expect(diagnosticValues).toHaveBeenCalledWith({
      actor: "application:ai",
      action: "AI_PARSE_ERROR",
      entity: "order_parser",
      entityId: undefined,
      afterJson: {
        model: "model-test",
        stage: "request",
        status: undefined,
        errorName: "GeminiCallError",
        errorCauseName: "TypeError",
      },
    });
  });

  it("classifies a malformed Gemini response as a parse-stage failure", async () => {
    const { database, diagnosticValues } = createParserDatabase([], null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: {} } }] }),
      }),
    );

    await expect(
      parseCustomerOrder(
        "http://llm.test",
        "secret-key",
        "model-test",
        "mensaje privado",
        database,
        Buffer.from("audio"),
        "audio/ogg",
      ),
    ).rejects.toMatchObject({ name: "GeminiCallError", stage: "parse" });

    expect(diagnosticValues).toHaveBeenCalledWith({
      actor: "application:ai",
      action: "AI_PARSE_ERROR",
      entity: "order_parser",
      entityId: undefined,
      afterJson: {
        model: "model-test",
        stage: "parse",
        status: undefined,
        errorName: "GeminiCallError",
      },
    });
  });

  it("records a text request transport failure with its cause", async () => {
    const { database, diagnosticValues } = createParserDatabase([], null);
    const cause = Object.assign(new TypeError("fetch failed"), { code: "EAI_AGAIN" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));

    await expect(
      parseCustomerOrder(
        "http://llm.test",
        "secret-key",
        "model-test",
        "mensaje privado",
        database,
      ),
    ).rejects.toMatchObject({ message: "LLM request failed", cause });

    expect(diagnosticValues).toHaveBeenCalledWith({
      actor: "application:ai",
      action: "AI_PARSE_ERROR",
      entity: "order_parser",
      entityId: undefined,
      afterJson: {
        model: "model-test",
        stage: "request",
        status: undefined,
        errorName: "Error",
        errorCauseName: "TypeError",
        errorCauseCode: "EAI_AGAIN",
      },
    });
  });

  it("normalizes a trailing slash in the LLM base URL", async () => {
    const { database } = createParserDatabase([], null);
    const fetchMock = successfulFetch({ items: [] });
    vi.stubGlobal("fetch", fetchMock);

    await parseCustomerOrder(
      "http://llm.test/",
      "secret-key",
      "model-test",
      "mensaje privado",
      database,
    );

    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://llm.test/chat/completions");
  });
});
