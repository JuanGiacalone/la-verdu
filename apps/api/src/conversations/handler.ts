import { eq } from "drizzle-orm";
import { transcribeWhatsAppAudio } from "../audio/transcribe.js";
import {
  type AvailabilityChange,
  applyChanges,
  proposeChanges,
  rejectChanges,
} from "../availability/service.js";
import type { WhatsAppChannel } from "../channels/whatsapp.js";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";
import { joinUrl } from "../http/url.js";
import type { GeminiThinkingLevel } from "../llm/gemini.js";
import {
  buildStockReportChanges,
  businessDateInTimezone,
  formatBranchClarification,
  formatProductClarification,
  formatStockReportEcho,
  parseOwnerStockReply,
  parseStockReport,
  resolveStockBranch,
  type StockReportBranch,
  type StockReportProduct,
} from "../products/stock-report.js";
import {
  createOwnerStockCheckStore,
  previousBusinessDate,
} from "../scheduler/owner-stock-check.js";
import type { SttProvider } from "../stt/interface.js";

export interface StaffMessageContext {
  readonly phoneE164: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly branchId: string;
  readonly branchShortName: string;
}

export interface ConversationDeps {
  readonly database: Database;
  readonly channel: WhatsAppChannel;
  readonly stt: SttProvider;
  readonly llmBaseUrl: string;
  readonly llmApiKey: string;
  readonly llmModel: string;
  readonly llmThinkingLevel?: GeminiThinkingLevel;
}

type MessageSource = "audio" | "text";
type ConversationContext = Record<string, unknown>;

interface PendingStockReportDraft {
  readonly productIds: readonly string[];
  readonly source: MessageSource;
}

interface PendingOwnerStockReply {
  readonly available: boolean;
  readonly source: MessageSource;
}

const CONFIRM_WORDS = new Set(["sí", "si", "s", "yes", "ok", "dale", "confirmo"]);
const STOCK_CONFIRM_WORDS = new Set(["sí", "si"]);
const REJECT_WORDS = new Set(["no", "n", "cancelar", "cancela"]);

function readStockDraft(context: ConversationContext): PendingStockReportDraft | undefined {
  const draft = context.pendingStockReportDraft as Partial<PendingStockReportDraft> | undefined;
  if (!Array.isArray(draft?.productIds) || (draft.source !== "audio" && draft.source !== "text")) {
    return undefined;
  }
  return {
    productIds: draft.productIds.filter((id): id is string => typeof id === "string"),
    source: draft.source,
  };
}

function readOwnerReply(context: ConversationContext): PendingOwnerStockReply | undefined {
  const reply = context.pendingOwnerStockReply as Partial<PendingOwnerStockReply> | undefined;
  if (
    typeof reply?.available !== "boolean" ||
    (reply.source !== "audio" && reply.source !== "text")
  ) {
    return undefined;
  }
  return { available: reply.available, source: reply.source };
}

async function loadCatalog(database: Database): Promise<{
  products: StockReportProduct[];
  aliases: Array<{ productId: string; textNormalized: string }>;
}> {
  const products = await database
    .select()
    .from(schema.product)
    .where(eq(schema.product.active, true));
  const aliases = await database.select().from(schema.productAlias);
  return { products, aliases };
}

async function proposeStockReport(
  deps: ConversationDeps,
  input: {
    readonly phoneE164: string;
    readonly staffId: string;
    readonly conversationId: string;
    readonly branch: StockReportBranch;
    readonly products: readonly StockReportProduct[];
    readonly productIds: readonly string[];
    readonly source: MessageSource;
  },
): Promise<void> {
  const businessDate = businessDateInTimezone(new Date(), input.branch.timezone);
  const changes = buildStockReportChanges(input.products, input.productIds);
  const changeSetId = await proposeChanges(deps.database, input.staffId, input.branch.id, changes, {
    businessDate,
    source: input.source,
  });
  await deps.database
    .update(schema.conversation)
    .set({
      contextJson: {
        pendingChangeSetId: changeSetId,
        pendingStockReportConfirmation: true,
      },
    })
    .where(eq(schema.conversation.id, input.conversationId));
  await deps.channel.sendText(
    input.phoneE164,
    formatStockReportEcho(input.branch, businessDate, input.products, input.productIds),
  );
}

async function applyOwnerStockReply(
  deps: ConversationDeps,
  input: {
    readonly phoneE164: string;
    readonly staffId: string;
    readonly conversationId: string;
    readonly branch: StockReportBranch;
    readonly products: readonly StockReportProduct[];
    readonly available: boolean;
    readonly source: MessageSource;
  },
): Promise<void> {
  const now = new Date();
  const missingBusinessDate = previousBusinessDate(now, input.branch.timezone);
  const businessDate = businessDateInTimezone(now, input.branch.timezone);
  const missingNames = await createOwnerStockCheckStore(deps.database).listMissingProducts(
    input.branch.id,
    missingBusinessDate,
  );
  const missing = new Set(missingNames);
  const products = input.products.filter((product) => missing.has(product.officialName));
  if (products.length === 0) {
    await deps.database
      .update(schema.conversation)
      .set({ contextJson: {} })
      .where(eq(schema.conversation.id, input.conversationId));
    await deps.channel.sendText(
      input.phoneE164,
      `No encontré productos faltantes de ayer en ${input.branch.fullName}.`,
    );
    return;
  }

  const availability = input.available ? "AVAILABLE" : "UNAVAILABLE";
  const changeSetId = await proposeChanges(
    deps.database,
    input.staffId,
    input.branch.id,
    products.map((product) => ({ productId: product.id, type: "availability", availability })),
    { businessDate, source: input.source },
  );
  await applyChanges(deps.database, changeSetId);
  await deps.database
    .update(schema.conversation)
    .set({ contextJson: {} })
    .where(eq(schema.conversation.id, input.conversationId));
  await deps.channel.sendText(
    input.phoneE164,
    input.available
      ? `Listo, marqué como disponibles: ${products.map((product) => product.officialName).join(", ")}.`
      : `Siguen no disponibles: ${products.map((product) => product.officialName).join(", ")}.`,
  );
}

/**
 * Handles an inbound message from a staff member.
 */
export async function handleStaffMessage(
  deps: ConversationDeps,
  phoneE164: string,
  waMessageId: string,
  type: "text" | "audio" | "other",
  text: string | undefined,
  mediaId: string | undefined,
): Promise<void> {
  const staffRows = await deps.database
    .select()
    .from(schema.staff)
    .where(eq(schema.staff.phoneE164, phoneE164))
    .limit(1);
  const staff = staffRows[0];
  if (!staff?.active) return;

  const assignments = await deps.database
    .select()
    .from(schema.staffBranch)
    .where(eq(schema.staffBranch.staffId, staff.id));
  const assignedBranchIds = new Set(assignments.map((assignment) => assignment.branchId));
  const branchRows = await deps.database.select().from(schema.branch);
  const branches = branchRows.filter((branch) => branch.active && assignedBranchIds.has(branch.id));
  if (branches.length === 0) {
    await deps.channel.sendText(phoneE164, "No tenés una sucursal asignada. Contactá al dueño.");
    return;
  }

  let convRows = await deps.database
    .select()
    .from(schema.conversation)
    .where(eq(schema.conversation.phoneE164, phoneE164))
    .limit(1);
  if (convRows.length === 0) {
    convRows = await deps.database
      .insert(schema.conversation)
      .values({ phoneE164, actorType: "STAFF" })
      .returning();
  }
  const conversation = convRows[0];
  if (!conversation) return;

  let messageText = text ?? "";
  if (type === "audio") {
    if (!mediaId) {
      await deps.channel.sendText(phoneE164, "No pude entender el audio. ¿Me lo podés escribir?");
      return;
    }
    try {
      messageText = await transcribeWhatsAppAudio(deps, { waMessageId, mediaId });
    } catch {
      await deps.channel.sendText(phoneE164, "No pude entender el audio. ¿Me lo podés escribir?");
      return;
    }
  }
  if (!messageText.trim()) {
    await deps.channel.sendText(phoneE164, "No entendí el mensaje. ¿Me lo podés escribir?");
    return;
  }

  const source: MessageSource = type === "audio" ? "audio" : "text";
  const context = (conversation.contextJson ?? {}) as ConversationContext;
  const pendingChangeSetId = context.pendingChangeSetId as string | undefined;
  const normalized = messageText.trim().toLowerCase();

  if (pendingChangeSetId) {
    const stockConfirmation = context.pendingStockReportConfirmation === true;
    const confirmed = stockConfirmation
      ? STOCK_CONFIRM_WORDS.has(normalized)
      : CONFIRM_WORDS.has(normalized);
    if (confirmed) {
      try {
        const { affectedProductIds, branchId } = await applyChanges(
          deps.database,
          pendingChangeSetId,
        );
        await deps.database
          .update(schema.conversation)
          .set({ contextJson: {} })
          .where(eq(schema.conversation.id, conversation.id));
        await deps.channel.sendText(phoneE164, "Listo, cambios aplicados.");
        if (affectedProductIds.length > 0) {
          const affectedOrders = await findAffectedOrdersForNotify(
            deps.database,
            branchId,
            affectedProductIds,
          );
          if (affectedOrders.length > 0) {
            await deps.channel.sendText(
              phoneE164,
              `Hay ${affectedOrders.length} pedido(s) con productos que dejaron de estar disponibles. Revisá el panel.`,
            );
          }
        }
      } catch {
        await deps.channel.sendText(
          phoneE164,
          "Hubo un error al aplicar los cambios. Intentá de nuevo.",
        );
      }
      return;
    }
    if (REJECT_WORDS.has(normalized)) {
      await rejectChanges(deps.database, pendingChangeSetId);
      await deps.database
        .update(schema.conversation)
        .set({ contextJson: {} })
        .where(eq(schema.conversation.id, conversation.id));
      await deps.channel.sendText(phoneE164, "OK, no se aplicó ningún cambio.");
      return;
    }
    if (stockConfirmation) {
      await deps.channel.sendText(phoneE164, "Para aplicar el reporte, respondé sí o no.");
      return;
    }
    await deps.database
      .update(schema.conversation)
      .set({ contextJson: {} })
      .where(eq(schema.conversation.id, conversation.id));
  }

  const stockDraft = readStockDraft(context);
  if (stockDraft) {
    const resolution = resolveStockBranch(messageText, branches);
    if (resolution.kind === "clarify") {
      await deps.channel.sendText(phoneE164, formatBranchClarification(branches));
      return;
    }
    const { products } = await loadCatalog(deps.database);
    await proposeStockReport(deps, {
      phoneE164,
      staffId: staff.id,
      conversationId: conversation.id,
      branch: resolution.branch,
      products,
      productIds: stockDraft.productIds,
      source: stockDraft.source,
    });
    return;
  }

  const ownerReply = readOwnerReply(context);
  if (ownerReply) {
    const resolution = resolveStockBranch(messageText, branches);
    if (resolution.kind === "clarify") {
      await deps.channel.sendText(phoneE164, formatBranchClarification(branches));
      return;
    }
    const { products } = await loadCatalog(deps.database);
    await applyOwnerStockReply(deps, {
      phoneE164,
      staffId: staff.id,
      conversationId: conversation.id,
      branch: resolution.branch,
      products,
      available: ownerReply.available,
      source: ownerReply.source,
    });
    return;
  }

  const { products, aliases } = await loadCatalog(deps.database);
  const parsedReport = parseStockReport(messageText, products, aliases);
  if (parsedReport.kind === "unknown") {
    await deps.channel.sendText(
      phoneE164,
      "No encontré el producto en el catálogo. Escribí el nombre completo para intentar de nuevo.",
    );
    return;
  }
  if (parsedReport.kind === "ambiguous") {
    await deps.channel.sendText(phoneE164, formatProductClarification(parsedReport.productNames));
    return;
  }
  if (parsedReport.kind === "report") {
    const resolution = resolveStockBranch(messageText, branches);
    if (resolution.kind === "clarify") {
      await deps.database
        .update(schema.conversation)
        .set({
          contextJson: {
            pendingStockReportDraft: {
              productIds: parsedReport.unavailableProductIds,
              source,
            },
          },
        })
        .where(eq(schema.conversation.id, conversation.id));
      await deps.channel.sendText(phoneE164, formatBranchClarification(branches));
      return;
    }
    await proposeStockReport(deps, {
      phoneE164,
      staffId: staff.id,
      conversationId: conversation.id,
      branch: resolution.branch,
      products,
      productIds: parsedReport.unavailableProductIds,
      source,
    });
    return;
  }

  if (staff.role === "OWNER") {
    const available = parseOwnerStockReply(messageText);
    if (available !== undefined) {
      const resolution = resolveStockBranch(messageText, branches);
      if (resolution.kind === "clarify") {
        await deps.database
          .update(schema.conversation)
          .set({ contextJson: { pendingOwnerStockReply: { available, source } } })
          .where(eq(schema.conversation.id, conversation.id));
        await deps.channel.sendText(phoneE164, formatBranchClarification(branches));
        return;
      }
      await applyOwnerStockReply(deps, {
        phoneE164,
        staffId: staff.id,
        conversationId: conversation.id,
        branch: resolution.branch,
        products,
        available,
        source,
      });
      return;
    }
  }

  const branch = branches[0];
  if (!branch) return;
  try {
    const changes = await parseStaffMessage(
      deps.llmBaseUrl,
      deps.llmApiKey,
      deps.llmModel,
      messageText,
      branch.id,
      deps.database,
    );
    if (changes.length === 0) {
      await deps.channel.sendText(
        phoneE164,
        'No entendí qué cambios querés hacer. Probá con algo como: "Hoy no hay banana. El tomate perita está a 2.400 el kilo."',
      );
      return;
    }
    const changeSetId = await proposeChanges(deps.database, staff.id, branch.id, changes);
    const echoLines = changes.map((change) => {
      if (change.type === "availability") {
        return `${change.productId}: ${change.availability === "UNAVAILABLE" ? "no disponible" : "disponible"}`;
      }
      if (change.type === "price") {
        return `${change.productId}: $${change.priceAmount}/${change.priceUnit}`;
      }
      return `${change.productId}: cambio`;
    });
    await deps.channel.sendText(
      phoneE164,
      `Entendí: ${echoLines.join(", ")}. ¿Lo aplico? Respondé sí o no.`,
    );
    await deps.database
      .update(schema.conversation)
      .set({ contextJson: { pendingChangeSetId: changeSetId } })
      .where(eq(schema.conversation.id, conversation.id));
  } catch (error) {
    console.error("Error parsing staff message:", error instanceof Error ? error.name : "Error");
    await deps.channel.sendText(
      phoneE164,
      "Tuve un problema procesando tu mensaje. ¿Me lo podés escribir de otra forma?",
    );
  }
}

async function findAffectedOrdersForNotify(
  db: Database,
  branchId: string,
  productIds: string[],
): Promise<string[]> {
  if (productIds.length === 0) return [];
  const orders = await db
    .select({ orderId: schema.orderItem.orderId })
    .from(schema.orderItem)
    .innerJoin(schema.order, eq(schema.order.id, schema.orderItem.orderId))
    .where(eq(schema.order.fulfillingBranchId, branchId));
  const affectedOrderIds = new Set<string>();
  for (const order of orders) {
    const items = await db
      .select({ productId: schema.orderItem.productId })
      .from(schema.orderItem)
      .where(eq(schema.orderItem.orderId, order.orderId));
    if (items.some((item) => productIds.includes(item.productId))) {
      affectedOrderIds.add(order.orderId);
    }
  }
  return [...affectedOrderIds];
}

/** Uses the LLM for the pre-existing mixed availability/price intent. */
async function parseStaffMessage(
  baseUrl: string,
  apiKey: string,
  model: string,
  message: string,
  _branchId: string,
  db: Database,
): Promise<AvailabilityChange[]> {
  const products = await db.select().from(schema.product).where(eq(schema.product.active, true));
  const productList = products
    .map((product) => `${product.officialName} (${product.unit})`)
    .join(", ");
  const systemPrompt = `Sos un asistente para una frutería. El personal te envía mensajes sobre cambios de disponibilidad y precios. Tu tarea es interpretar el mensaje y devolver un JSON con los cambios.

Productos disponibles en el catálogo: ${productList}

Formato de respuesta (JSON array):
[
  { "productName": "nombre del producto", "type": "availability", "status": "UNAVAILABLE" | "AVAILABLE" },
  { "productName": "nombre del producto", "type": "price", "amount": 2400, "unit": "KG" | "UNIT" }
]

Reglas:
- "no hay", "se acabó", "falta" → availability UNAVAILABLE
- "volvió", "llegó", "hay de nuevo" → availability AVAILABLE
- "está a X", "precio X" → price con amount X (número, sin formato)
- Si no podés interpretar algún producto, omitilo.
- Respondé SOLO con el JSON array, sin texto adicional.`;

  const response = await fetch(joinUrl(baseUrl, "chat/completions"), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: message },
      ],
      temperature: 0,
    }),
  });
  if (!response.ok) throw new Error(`LLM failed: ${response.status}`);
  const data = (await response.json()) as {
    choices: Array<{ message: { content: string } }>;
  };
  const content = data.choices[0]?.message?.content ?? "[]";
  let parsed: Array<{
    productName: string;
    type: string;
    status?: string;
    amount?: number;
    unit?: string;
  }>;
  try {
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[0] : content);
  } catch {
    throw new Error("Could not parse LLM response as JSON");
  }

  const changes: AvailabilityChange[] = [];
  for (const item of parsed) {
    const product = products.find(
      (candidate) => candidate.officialName.toLowerCase() === item.productName.toLowerCase(),
    );
    if (!product) {
      const fuzzy = products.find((candidate) =>
        candidate.officialName.toLowerCase().includes(item.productName.toLowerCase()),
      );
      if (!fuzzy) continue;
      item.productName = fuzzy.officialName;
    }
    const resolvedProduct = products.find(
      (candidate) => candidate.officialName.toLowerCase() === item.productName.toLowerCase(),
    );
    if (!resolvedProduct) continue;
    if (item.type === "availability") {
      changes.push({
        productId: resolvedProduct.id,
        type: "availability",
        availability: item.status === "UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE",
      });
    } else if (item.type === "price" && item.amount !== undefined) {
      changes.push({
        productId: resolvedProduct.id,
        type: "price",
        priceAmount: item.amount,
        priceUnit:
          (item.unit as "KG" | "UNIT" | "BUNCH") ??
          (resolvedProduct.unit as "KG" | "UNIT" | "BUNCH"),
      });
    }
  }
  return changes;
}
