import { describe, expect, it, vi } from "vitest";
import type { Database } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";
import { recordDiagnostic } from "../src/diagnostics.js";

describe("recordDiagnostic", () => {
  it("stores structured application output and redacts sensitive values recursively", async () => {
    const values = vi.fn().mockResolvedValue(undefined);
    const insert = vi.fn().mockReturnValue({ values });
    const database = { insert } as unknown as Database;

    await recordDiagnostic(database, {
      action: "AI_ERROR",
      entity: "conversation",
      entityId: "conversation-1",
      details: {
        output: "No pude procesar el pedido",
        authorization: "Bearer secret",
        nested: [{ apiKey: "private-key", attempt: 1 }],
      },
    });

    expect(insert).toHaveBeenCalledWith(schema.auditLog);
    expect(values).toHaveBeenCalledWith({
      actor: "application:ai",
      action: "AI_ERROR",
      entity: "conversation",
      entityId: "conversation-1",
      afterJson: {
        output: "No pude procesar el pedido",
        authorization: "[redacted]",
        nested: [{ apiKey: "[redacted]", attempt: 1 }],
      },
    });
  });
});
