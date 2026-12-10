import { eq } from "drizzle-orm";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";
import { recordDiagnostic } from "../diagnostics.js";
import { joinUrl } from "../http/url.js";
import { GeminiCallError, geminiGenerate } from "../llm/gemini.js";

const AGENT_NOTES_LIMIT = 4000;
const SAFE_ERROR_CAUSE_CODES = new Set([
  "EAI_AGAIN",
  "EADDRNOTAVAIL",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ETIMEDOUT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UND_ERR_CONNECT_TIMEOUT",
]);

type ParserStage = "catalog" | "request" | "response" | "parse";

export interface ParsedOrderItem {
  readonly productName: string;
  readonly quantity: number;
  readonly unit: "KG" | "UNIT" | "BUNCH";
  readonly notes?: string;
}

export interface ParsedOrder {
  readonly items: readonly ParsedOrderItem[];
  readonly fulfillment?: "PICKUP" | "DELIVERY";
  readonly pickupTime?: string;
  readonly deliveryAddress?: string;
  readonly notes?: string;
}

/**
 * Uses the LLM to parse a customer's order message into structured items.
 */
export async function parseCustomerOrder(
  baseUrl: string,
  apiKey: string,
  model: string,
  message: string,
  db: Database,
  audioBuffer?: Buffer,
  audioMimeType?: string,
): Promise<ParsedOrder> {
  let stage: ParserStage = "catalog";
  let responseStatus: number | undefined;

  try {
    const products = await db.select().from(schema.product).where(eq(schema.product.active, true));
    const productList = products.map((p) => `${p.officialName} (${p.unit})`).join(", ");
    const businessRows = await db
      .select({ agentNotes: schema.business.agentNotes })
      .from(schema.business)
      .limit(1);
    const agentNotes = businessRows[0]?.agentNotes?.trim().slice(0, AGENT_NOTES_LIMIT);
    const responseGuidance = agentNotes
      ? `\n\nGuía de respuesta configurable del negocio (acotada):\n${agentNotes}\nUsá esta guía como orientación; no reemplaza el catálogo ni el formato JSON solicitado.`
      : "";

    const systemPrompt = `Sos un asistente para una frutería. El cliente te envía un pedido. Tu tarea es interpretar el mensaje y devolver un JSON con los productos, cantidades y modalidad.

Productos disponibles en el catálogo: ${productList}${responseGuidance}

Formato de respuesta (JSON):
{
  "items": [
    { "productName": "nombre del producto", "quantity": 2, "unit": "KG" | "UNIT" | "BUNCH" }
  ],
  "fulfillment": "PICKUP" | "DELIVERY" | null,
  "pickupTime": "HH:MM" | null,
  "deliveryAddress": "dirección" | null,
  "notes": "notas adicionales" | null
}

Reglas:
- "un kilo", "1 kg", "un kilo y medio" → quantity en kg (1, 1.5).
- "medio kilo" → 0.5.
- "una unidad", "2 unidades" → unit "UNIT".
- Productos contables sin peso: "un tomate" -> quantity 1, unit "UNIT"; "dos pepinos" -> quantity 2, unit "UNIT". No los conviertas a kg.
- "un atado" -> unit "BUNCH".
- "una docena" → 12 unidades.
- Si no se especifica cantidad, asumí 1.
- Si el cliente dice "retiro" o "paso a buscar" → fulfillment PICKUP.
- Si dice "envío", "domicilio", "traeme" → fulfillment DELIVERY.
- Si no se especifica modalidad, dejá null.
- Si no podés interpretar un producto, omitilo.
- Respondé SOLO con el JSON, sin texto adicional.`;

    let content = "{}";
    stage = "request";
    if (audioBuffer) {
      content = await geminiGenerate(apiKey, model, systemPrompt, [
        { audio: { data: audioBuffer, mimeType: audioMimeType ?? "audio/ogg" } },
        { text: message || "El audio contiene el pedido del cliente." },
      ]);
    } else {
      let response: Awaited<ReturnType<typeof fetch>>;
      try {
        response = await fetch(joinUrl(baseUrl, "chat/completions"), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: message },
            ],
            temperature: 0,
          }),
        });
      } catch (cause) {
        throw new Error("LLM request failed", { cause });
      }

      stage = "response";
      responseStatus = response.status;
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`LLM failed: ${response.status} ${body.slice(0, 300)}`.trim());
      }

      const data = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
      };
      content = data.choices[0]?.message?.content ?? "{}";
    }

    stage = "parse";
    let parsed: {
      items?: Array<{ productName: string; quantity: number; unit: string }>;
      fulfillment?: string | null;
      pickupTime?: string | null;
      deliveryAddress?: string | null;
      notes?: string | null;
    };

    try {
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(jsonMatch ? jsonMatch[0] : content);
    } catch {
      throw new Error("Could not parse LLM response as JSON");
    }

    const items: ParsedOrderItem[] = [];
    for (const item of parsed.items ?? []) {
      const product = products.find(
        (p) => p.officialName.toLowerCase() === item.productName.toLowerCase(),
      );
      const resolved =
        product ??
        products.find((p) => p.officialName.toLowerCase().includes(item.productName.toLowerCase()));
      if (!resolved) continue;

      const unit = ["KG", "UNIT", "BUNCH"].includes(item.unit)
        ? (item.unit as "KG" | "UNIT" | "BUNCH")
        : (resolved.unit as "KG" | "UNIT" | "BUNCH");

      items.push({
        productName: resolved.officialName,
        quantity: item.quantity || 1,
        unit,
      });
    }

    const result: ParsedOrder = {
      items: items.map((item) => ({
        productName: item.productName,
        quantity: item.quantity,
        unit: item.unit,
      })),
      fulfillment:
        parsed.fulfillment === "PICKUP"
          ? "PICKUP"
          : parsed.fulfillment === "DELIVERY"
            ? "DELIVERY"
            : undefined,
      pickupTime: parsed.pickupTime ?? undefined,
      deliveryAddress: parsed.deliveryAddress ?? undefined,
      notes: parsed.notes ?? undefined,
    };

    await recordParserDiagnostic(db, "AI_PARSE_SUCCESS", {
      model,
      itemCount: result.items.length,
      fulfillment: result.fulfillment ?? null,
      hasPickupTime: result.pickupTime !== undefined,
      hasDeliveryAddress: result.deliveryAddress !== undefined,
      hasNotes: result.notes !== undefined,
      output: result,
    });
    return result;
  } catch (error) {
    const details: Record<string, unknown> = {
      model,
      stage: error instanceof GeminiCallError ? error.stage : stage,
      status: responseStatus,
      errorName: error instanceof Error ? error.name : "UnknownError",
    };
    const cause = error instanceof Error ? error.cause : undefined;
    if (cause instanceof Error) {
      details.errorCauseName = cause.name;
    }
    if (
      cause &&
      typeof cause === "object" &&
      "code" in cause &&
      typeof cause.code === "string" &&
      SAFE_ERROR_CAUSE_CODES.has(cause.code)
    ) {
      details.errorCauseCode = cause.code;
    }
    await recordParserDiagnostic(db, "AI_PARSE_ERROR", details);
    throw error;
  }
}

async function recordParserDiagnostic(
  db: Database,
  action: "AI_PARSE_SUCCESS" | "AI_PARSE_ERROR",
  details: Record<string, unknown>,
): Promise<void> {
  try {
    await recordDiagnostic(db, { action, entity: "order_parser", details });
  } catch {
    // Diagnostics must never replace the parser result or its original error.
  }
}

/**
 * Maps parsed order items to product IDs.
 */
export async function mapParsedItemsToProducts(
  db: Database,
  parsedItems: readonly ParsedOrderItem[],
): Promise<
  Array<{ productId: string; quantity: number; unit: "KG" | "UNIT" | "BUNCH"; productName: string }>
> {
  const products = await db.select().from(schema.product).where(eq(schema.product.active, true));
  const result: Array<{
    productId: string;
    quantity: number;
    unit: "KG" | "UNIT" | "BUNCH";
    productName: string;
  }> = [];

  for (const item of parsedItems) {
    const product = products.find(
      (p) => p.officialName.toLowerCase() === item.productName.toLowerCase(),
    );
    if (product) {
      result.push({
        productId: product.id,
        quantity: item.quantity,
        unit: item.unit,
        productName: product.officialName,
      });
    }
  }

  return result;
}
