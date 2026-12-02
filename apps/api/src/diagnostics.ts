import type { Database } from "./db/client.js";
import * as schema from "./db/schema.js";

const SENSITIVE_KEY = /(authorization|cookie|token|secret|password|api[-_]?key|phone(?:e164)?)/i;
const REDACTED = "[redacted]";

export interface DiagnosticInput {
  action: string;
  entity: string;
  entityId?: string;
  actor?: string;
  details: Record<string, unknown>;
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        SENSITIVE_KEY.test(key) ? REDACTED : sanitizeValue(nested),
      ]),
    );
  }
  return value;
}

/** Persists safe, structured diagnostics without logging credentials or phone numbers. */
export async function recordDiagnostic(database: Database, input: DiagnosticInput): Promise<void> {
  await database.insert(schema.auditLog).values({
    actor: input.actor ?? (input.action.startsWith("AI_") ? "application:ai" : "application"),
    action: input.action,
    entity: input.entity,
    entityId: input.entityId,
    afterJson: sanitizeValue(input.details) as Record<string, unknown>,
  });
}
