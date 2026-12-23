import { eq } from "drizzle-orm";
import { transcribeWhatsAppAudio } from "../audio/transcribe.js";
import type { WhatsAppChannel } from "../channels/whatsapp.js";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";
import type { GeminiThinkingLevel } from "../llm/gemini.js";
import {
  mapParsedItemsToProducts,
  type ParsedOrder,
  parseCustomerOrder,
} from "../orders/parser.js";
import {
  cancelOrder,
  confirmOrder,
  createDraftOrder,
  findLatestOrder,
  formatOrderSummary,
  modifyOrder,
  validateOrder,
} from "../orders/service.js";
import type { SttProvider } from "../stt/interface.js";
import { processOnboardingStep, startOnboarding } from "./onboarding.js";
import { answerCustomerQuery } from "./queries.js";

export interface CustomerDeps {
  readonly database: Database;
  readonly channel: WhatsAppChannel;
  readonly stt: SttProvider;
  readonly llmBaseUrl: string;
  readonly llmApiKey: string;
  readonly llmModel: string;
  readonly llmThinkingLevel?: GeminiThinkingLevel;
}

const CONFIRM_WORDS = new Set(["sí", "si", "s", "yes", "ok", "dale", "confirmo", "correcto"]);
const REJECT_WORDS = new Set(["no", "n", "cancelar", "cancela", "anular"]);
const POST_ORDER_TTL_MS = 30 * 60 * 1000;

interface PostOrderState {
  readonly lastOrderId: string;
  readonly lastOrderNumber: number;
  readonly fulfillingBranchId: string;
  readonly confirmedAt: string;
}

function normalizeFollowup(message: string): string {
  return message
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[¡!¿?.,;:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function activePostOrder(context: Record<string, unknown>): PostOrderState | null {
  const { lastOrderId, lastOrderNumber, fulfillingBranchId, confirmedAt } = context;
  if (
    typeof lastOrderId !== "string" ||
    typeof lastOrderNumber !== "number" ||
    typeof fulfillingBranchId !== "string" ||
    typeof confirmedAt !== "string"
  ) {
    return null;
  }
  const age = Date.now() - new Date(confirmedAt).getTime();
  if (!Number.isFinite(age) || age < 0 || age > POST_ORDER_TTL_MS) return null;
  return { lastOrderId, lastOrderNumber, fulfillingBranchId, confirmedAt };
}

function isThanksOrSmallTalk(normalized: string): boolean {
  if (/\bgracias\b/.test(normalized)) return true;
  return /^(?:perfecto|genial|buenisimo|dale|ok|okay|listo|muy bien|todo bien|como estas|como andas)$/.test(
    normalized,
  );
}

function isAppendRequest(normalized: string): boolean {
  return /\b(?:agrega\w*|suma\w*|anade\w*|anadir|pone\w*)\b/.test(normalized);
}

function isFreshOrderRequest(normalized: string): boolean {
  return (
    /\b(?:nuevo|nueva|otro|otra)\s+pedido\b/.test(normalized) ||
    /^(?:quiero|quisiera|necesito|haceme|armame)\b.*\bpedido\b/.test(normalized)
  );
}

function isExistingOrderCommand(normalized: string): boolean {
  return /\b(?:cancelar|cancela|anular|modificar|cambiar)\b/.test(normalized);
}

/**
 * Handles an inbound message from a customer.
 */
export async function handleCustomerMessage(
  deps: CustomerDeps,
  phoneE164: string,
  waMessageId: string,
  type: "text" | "audio" | "other",
  text: string | undefined,
  mediaId: string | undefined,
): Promise<void> {
  // Look up customer.
  const customerRows = await deps.database
    .select()
    .from(schema.customer)
    .where(eq(schema.customer.phoneE164, phoneE164))
    .limit(1);

  const customer = customerRows[0];

  // Find or create conversation.
  let convRows = await deps.database
    .select()
    .from(schema.conversation)
    .where(eq(schema.conversation.phoneE164, phoneE164))
    .limit(1);

  if (convRows.length === 0) {
    const rows = await deps.database
      .insert(schema.conversation)
      .values({ phoneE164, actorType: "CUSTOMER" })
      .returning();
    convRows = rows;
  }

  const conversation = convRows[0];
  if (!conversation) return;

  // Inbound message is already stored by the webhook; do not insert again.

  // Audio is transcribed once; every subsequent flow uses the existing text path.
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

  // Handle onboarding for new customers.
  if (!customer?.consentAt) {
    const context = (conversation.contextJson ?? {}) as Record<string, unknown>;
    const step = (context.onboardingStep as string) ?? "privacy";

    if (step === "privacy" && !context.onboardingStep) {
      // First contact: send privacy notice.
      const { message, step: nextStep } = await startOnboarding(deps.database, phoneE164);
      await deps.database
        .update(schema.conversation)
        .set({ contextJson: { onboardingStep: nextStep } })
        .where(eq(schema.conversation.id, conversation.id));
      await deps.channel.sendText(phoneE164, message);
      return;
    }

    const onboardingContext = {
      step: step as "privacy" | "name" | "address" | "branch" | "done",
      name: context.onboardingName as string | undefined,
      address: context.onboardingAddress as string | undefined,
      usualFulfillment: context.onboardingFulfillment as "PICKUP" | "DELIVERY" | undefined,
    };

    const result = await processOnboardingStep(
      deps.database,
      phoneE164,
      onboardingContext,
      messageText,
    );

    const newContext: Record<string, unknown> = { ...context, onboardingStep: result.step };
    if (result.completed) {
      newContext.onboardingStep = "done";
    } else {
      // Track intermediate data.
      if (onboardingContext.step === "name" && messageText.trim().length >= 2) {
        newContext.onboardingName = messageText.trim();
      }
      if (onboardingContext.step === "address") {
        const lower = messageText.toLowerCase();
        if (lower.includes("domicilio") || lower.includes("envio") || lower.includes("envío")) {
          newContext.onboardingFulfillment = "DELIVERY";
        } else if (lower.includes("retiro") || lower.includes("retirar")) {
          newContext.onboardingFulfillment = "PICKUP";
        } else if (messageText.trim().length > 5) {
          newContext.onboardingAddress = messageText.trim();
          newContext.onboardingFulfillment = "DELIVERY";
        }
      }
    }

    await deps.database
      .update(schema.conversation)
      .set({ contextJson: newContext })
      .where(eq(schema.conversation.id, conversation.id));

    await deps.channel.sendText(phoneE164, result.message);
    return;
  }

  // Returning customer.
  const context = (conversation.contextJson ?? {}) as Record<string, unknown>;
  const pendingOrderId = context.pendingOrderId as string | undefined;
  const pendingConfirmation = context.pendingConfirmation as boolean | undefined;

  // Resume the draft that is only missing its pickup time.
  if (context.awaitingPickupTime === true && pendingOrderId) {
    const updatedOrders = await deps.database
      .update(schema.order)
      .set({ pickupTime: messageText.trim(), updatedAt: new Date() })
      .where(eq(schema.order.id, pendingOrderId))
      .returning({ paymentMethodId: schema.order.paymentMethodId });
    const updatedOrder = updatedOrders[0];
    if (!updatedOrder) {
      throw new Error(`order ${pendingOrderId} is missing while awaiting pickup time`);
    }

    let methodLabel = "Efectivo";
    if (updatedOrder.paymentMethodId) {
      const paymentMethods = await deps.database
        .select()
        .from(schema.paymentMethod)
        .where(eq(schema.paymentMethod.id, updatedOrder.paymentMethodId))
        .limit(1);
      methodLabel = paymentMethods[0]?.label ?? methodLabel;
    }

    const summary = await formatOrderSummary(deps.database, pendingOrderId);
    await deps.channel.sendText(
      phoneE164,
      `Confirmo tu pedido:\n${summary}\nPago: ${methodLabel}\n¿Está todo bien? Respondé sí para confirmar.`,
    );
    await deps.database
      .update(schema.conversation)
      .set({ contextJson: { pendingOrderId, pendingConfirmation: true } })
      .where(eq(schema.conversation.id, conversation.id));
    return;
  }

  // Handle confirmation/rejection of a pending order.
  if (pendingConfirmation && pendingOrderId) {
    const normalized = messageText.trim().toLowerCase();
    if (CONFIRM_WORDS.has(normalized)) {
      // Read order status BEFORE confirming (for kind determination).
      const preRows = await deps.database
        .select({
          status: schema.order.status,
          version: schema.order.version,
          fulfillingBranchId: schema.order.fulfillingBranchId,
          preferredBranchId: schema.order.preferredBranchId,
        })
        .from(schema.order)
        .where(eq(schema.order.id, pendingOrderId))
        .limit(1);
      const preOrder = preRows[0];
      const preStatus = preOrder?.status;
      const wasDraft = preStatus === "DRAFT";

      if (wasDraft && preOrder) {
        const storedItems = await deps.database
          .select()
          .from(schema.orderItem)
          .where(eq(schema.orderItem.orderId, pendingOrderId));
        const targetBranchId = preOrder.fulfillingBranchId ?? preOrder.preferredBranchId ?? "";
        const validation = await validateOrder(
          deps.database,
          targetBranchId,
          storedItems.map((item) => ({
            productId: item.productId,
            quantity: Number(item.quantity),
            unit: item.unit,
          })),
        );

        if (!validation.valid || validation.derived) {
          const affectedProducts = await getProductNames(
            deps.database,
            validation.unavailableItems as string[],
          );
          const affectedNames = affectedProducts.join(", ");

          if (validation.derived && validation.derivedBranchId) {
            const derivedBranches = await deps.database
              .select()
              .from(schema.branch)
              .where(eq(schema.branch.id, validation.derivedBranchId))
              .limit(1);
            const derivedBranchName = derivedBranches[0]?.fullName ?? "otra sucursal";
            await deps.channel.sendText(
              phoneE164,
              `Ya no hay disponibilidad de: ${affectedNames} en la sucursal original. Tu pedido sigue sin confirmar. Si querés, podés elegir prepararlo en ${derivedBranchName}; también podés quitar o cambiar esos productos, o cancelar el pedido.`,
            );
          } else {
            await deps.channel.sendText(
              phoneE164,
              `Ya no hay disponibilidad de: ${affectedNames}. Tu pedido sigue sin confirmar. Podés quitar o cambiar esos productos, o responder "cancelar" para cancelar el pedido.`,
            );
          }
          return;
        }
      }

      const orderNumber = await confirmOrder(deps.database, pendingOrderId);

      // Keep a short-lived route to the order that was just confirmed.
      await deps.database
        .update(schema.conversation)
        .set({
          contextJson: {
            lastOrderId: pendingOrderId,
            lastOrderNumber: orderNumber,
            fulfillingBranchId: preOrder?.fulfillingBranchId ?? preOrder?.preferredBranchId ?? "",
            confirmedAt: new Date().toISOString(),
          },
        })
        .where(eq(schema.conversation.id, conversation.id));

      // Get payment method for message.
      const orderRows = await deps.database
        .select()
        .from(schema.order)
        .where(eq(schema.order.id, pendingOrderId))
        .limit(1);
      const order = orderRows[0];
      let paymentMethodName = "";
      if (order?.paymentMethodId) {
        const pmRows = await deps.database
          .select()
          .from(schema.paymentMethod)
          .where(eq(schema.paymentMethod.id, order.paymentMethodId))
          .limit(1);
        paymentMethodName = pmRows[0]?.label ?? "";
      }

      const moment = order?.fulfillment === "PICKUP" ? "retirar" : "recibir";
      await deps.channel.sendText(
        phoneE164,
        `Listo, tu pedido #${orderNumber} quedó confirmado. Pagás con ${paymentMethodName} al ${moment}. Los precios son referenciales y pueden cambiar. El total final lo define el peso en la balanza.`,
      );

      // Enqueue print job.
      const postRows = await deps.database
        .select()
        .from(schema.order)
        .where(eq(schema.order.id, pendingOrderId))
        .limit(1);
      const postOrder = postRows[0];
      if (!postOrder) {
        throw new Error(`order ${pendingOrderId} is missing after confirmation`);
      }
      const version = postOrder.version;
      const kind = wasDraft ? "NEW" : "MODIFICATION";
      if (kind === "MODIFICATION") {
        const { supersedeOldJobs } = await import("../printing/queue.js");
        await supersedeOldJobs(deps.database, pendingOrderId, version);
      }
      const { buildPrintJobData, isBranchClosed } = await import("../printing/build-job-data.js");
      const { createPrintJob } = await import("../printing/queue.js");
      const data = await buildPrintJobData(deps.database, pendingOrderId, kind, version);
      const branchId = postOrder.fulfillingBranchId as string;
      const held = await isBranchClosed(deps.database, branchId);
      await createPrintJob(deps.database, {
        orderId: pendingOrderId,
        orderVersion: version,
        branchId,
        kind,
        data,
        held,
      });

      return;
    }

    if (REJECT_WORDS.has(normalized)) {
      // Cancel the draft.
      await cancelOrder(deps.database, pendingOrderId);
      await deps.database
        .update(schema.conversation)
        .set({ contextJson: {} })
        .where(eq(schema.conversation.id, conversation.id));
      await deps.channel.sendText(phoneE164, "OK, no se confirmó el pedido. ¿Necesitás algo más?");
      return;
    }
  }

  // Answer direct customer questions without invoking the order parser or sending the catalog.
  const queryResponse = await answerCustomerQuery(deps.database, customer, messageText);
  if (queryResponse) {
    await deps.channel.sendText(phoneE164, queryResponse);
    return;
  }

  // Route post-confirmation follow-ups before they can fall through to the new-order parser.
  const postOrder = activePostOrder(context);
  if (postOrder) {
    const normalized = normalizeFollowup(messageText);
    if (isThanksOrSmallTalk(normalized)) {
      await deps.channel.sendText(phoneE164, "¡De nada! Cualquier cosa, avisame.");
      return;
    }
    if (isAppendRequest(normalized)) {
      await appendToConfirmedOrder(deps, phoneE164, conversation.id, postOrder, messageText);
      return;
    }
    if (isFreshOrderRequest(normalized)) {
      await deps.database
        .update(schema.conversation)
        .set({ contextJson: {} })
        .where(eq(schema.conversation.id, conversation.id));
    } else if (!isExistingOrderCommand(normalized)) {
      await deps.channel.sendText(
        phoneE164,
        `¿Querés agregar productos al pedido #${postOrder.lastOrderNumber} o empezar un pedido nuevo? Para agregar, escribime por ejemplo "agregame 1 kg de tomate"; para uno nuevo, escribime "nuevo pedido".`,
      );
      return;
    }
  }

  // Check for modification/cancellation of existing order.
  const lower = messageText.toLowerCase();
  if (lower.includes("modificar") || lower.includes("cambiar") || lower.includes("agregar")) {
    const latestOrderId = await findLatestOrder(deps.database, customer.id);
    if (latestOrderId) {
      await deps.channel.sendText(
        phoneE164,
        "¿Qué querés modificar en tu pedido? Escribime los cambios.",
      );
      await deps.database
        .update(schema.conversation)
        .set({ contextJson: { modifyingOrderId: latestOrderId } })
        .where(eq(schema.conversation.id, conversation.id));
      return;
    }
  }

  if (lower.includes("cancelar") || lower.includes("anular")) {
    const latestOrderId = await findLatestOrder(deps.database, customer.id);
    if (latestOrderId) {
      await cancelOrder(deps.database, latestOrderId);
      await deps.database
        .update(schema.conversation)
        .set({ contextJson: {} })
        .where(eq(schema.conversation.id, conversation.id));
      await deps.channel.sendText(phoneE164, "Cancelé tu pedido. ¿Necesitás algo más?");
      return;
    }
    await deps.channel.sendText(phoneE164, "No tenés pedidos pendientes para cancelar.");
    return;
  }

  // Handle modification of an existing order.
  const modifyingOrderId = context.modifyingOrderId as string | undefined;
  if (modifyingOrderId) {
    // Parse the modification as a new order.
    const parsed = await parseCustomerOrderWithFallback(deps, phoneE164, messageText);
    if (!parsed) return;

    const mappedItems = await mapParsedItemsToProducts(deps.database, parsed.items);
    if (mappedItems.length === 0) {
      await deps.channel.sendText(
        phoneE164,
        "No entendí qué productos querés. ¿Me lo podés escribir de otra forma?",
      );
      return;
    }

    // Validate availability.
    const preferredBranchId = customer.preferredBranchId ?? (await getDefaultBranch(deps.database));
    const validation = await validateOrder(
      deps.database,
      preferredBranchId,
      mappedItems.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        unit: i.unit,
      })),
    );

    if (!validation.valid) {
      await deps.channel.sendText(phoneE164, validation.errors.join("\n"));
      // Notify staff.
      await void notifyStaffAboutIssue(
        deps.database,
        deps.channel,
        preferredBranchId,
        validation.unavailableItems as string[],
      );
      return;
    }

    const fulfillingBranchId = validation.derivedBranchId ?? preferredBranchId;

    // Apply modification.
    await modifyOrder(deps.database, modifyingOrderId, {
      items: mappedItems.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        unit: i.unit,
        requestedText: i.productName,
      })),
      fulfillment: parsed.fulfillment,
      pickupTime: parsed.pickupTime,
      deliveryAddress: parsed.deliveryAddress,
      notes: parsed.notes,
    });

    // Update fulfilling branch if derived.
    if (validation.derived) {
      await deps.database
        .update(schema.order)
        .set({ fulfillingBranchId, derived: true })
        .where(eq(schema.order.id, modifyingOrderId));
    }

    await deps.database
      .update(schema.conversation)
      .set({ contextJson: {} })
      .where(eq(schema.conversation.id, conversation.id));

    const summary = await formatOrderSummary(deps.database, modifyingOrderId);
    await deps.channel.sendText(
      phoneE164,
      `Actualicé tu pedido #${modifyingOrderId}. Te confirmo el resumen:\n${summary}\n¿Está todo bien?`,
    );

    // Set pending confirmation for the modification.
    await deps.database
      .update(schema.conversation)
      .set({ contextJson: { pendingOrderId: modifyingOrderId, pendingConfirmation: true } })
      .where(eq(schema.conversation.id, conversation.id));

    return;
  }

  // New order flow.
  const parsed = await parseCustomerOrderWithFallback(deps, phoneE164, messageText);
  if (!parsed) return;

  const mappedItems = await mapParsedItemsToProducts(deps.database, parsed.items);
  if (mappedItems.length === 0) {
    await deps.channel.sendText(
      phoneE164,
      "No entendí qué productos querés. ¿Me lo podés escribir de otra forma?",
    );
    return;
  }

  // Determine preferred branch.
  const preferredBranchId = customer.preferredBranchId ?? (await getDefaultBranch(deps.database));

  // Validate availability.
  const validation = await validateOrder(
    deps.database,
    preferredBranchId,
    mappedItems.map((i) => ({
      productId: i.productId,
      quantity: i.quantity,
      unit: i.unit,
    })),
  );

  if (!validation.valid) {
    await deps.channel.sendText(phoneE164, validation.errors.join("\n"));
    await void notifyStaffAboutIssue(
      deps.database,
      deps.channel,
      preferredBranchId,
      validation.unavailableItems as string[],
    );
    return;
  }

  const fulfillingBranchId = validation.derivedBranchId ?? preferredBranchId;
  const derived = validation.derived;

  // Determine fulfillment.
  let fulfillment: "PICKUP" | "DELIVERY" = customer.usualFulfillment as "PICKUP" | "DELIVERY";
  if (parsed.fulfillment) {
    fulfillment = parsed.fulfillment;
  }

  // Check delivery enabled for fulfilling branch.
  const branchRows = await deps.database
    .select()
    .from(schema.branch)
    .where(eq(schema.branch.id, fulfillingBranchId))
    .limit(1);
  const branch = branchRows[0];

  if (fulfillment === "DELIVERY" && branch && !branch.deliveryEnabled) {
    await deps.channel.sendText(
      phoneE164,
      "En esa sucursal por ahora solo hacemos retiro en el local.",
    );
    fulfillment = "PICKUP";
  }

  // Get active payment methods for the fulfilling branch.
  const paymentMethods = await deps.database
    .select()
    .from(schema.branchPaymentMethod)
    .innerJoin(
      schema.paymentMethod,
      eq(schema.paymentMethod.id, schema.branchPaymentMethod.paymentMethodId),
    )
    .where(eq(schema.branchPaymentMethod.branchId, fulfillingBranchId));

  const activeMethods = paymentMethods.filter(
    (pm) => pm.branch_payment_method.enabled && pm.payment_method.active !== false,
  );

  // Determine pickup time.
  let pickupTime: string | undefined = parsed.pickupTime;
  if (fulfillment === "PICKUP" && !pickupTime) {
    // Ask for pickup time.
    // For now, use a default. In production, ask the customer.
    pickupTime = undefined;
  }

  // Determine delivery address.
  let deliveryAddress: string | undefined = parsed.deliveryAddress;
  if (fulfillment === "DELIVERY" && !deliveryAddress) {
    deliveryAddress = customer.addressText ?? undefined;
  }

  // Get payment method ID (default to first active).
  const defaultPaymentMethodId = activeMethods[0]?.payment_method.id;

  // Create draft order.
  const orderId = await createDraftOrder(deps.database, {
    customerId: customer.id,
    preferredBranchId,
    items: mappedItems.map((i) => ({
      productId: i.productId,
      quantity: i.quantity,
      unit: i.unit,
      requestedText: i.productName,
    })),
    fulfillment,
    pickupTime,
    deliveryAddress,
    paymentMethodId: defaultPaymentMethodId,
    notes: parsed.notes,
    source: "CUSTOMER",
    waMessageId,
  });

  // Update fulfilling branch and derived flag.
  if (fulfillingBranchId !== preferredBranchId || derived) {
    await deps.database
      .update(schema.order)
      .set({ fulfillingBranchId, derived })
      .where(eq(schema.order.id, orderId));
  }

  // Notify about derivation.
  if (derived) {
    const preferredBranchRows = await deps.database
      .select()
      .from(schema.branch)
      .where(eq(schema.branch.id, preferredBranchId))
      .limit(1);
    const fulfillingBranchRows = await deps.database
      .select()
      .from(schema.branch)
      .where(eq(schema.branch.id, fulfillingBranchId))
      .limit(1);

    const preferredName = preferredBranchRows[0]?.fullName ?? "";
    const fulfillingName = fulfillingBranchRows[0]?.fullName ?? "";

    await deps.channel.sendText(
      phoneE164,
      `En ${preferredName} no tenemos todos los productos. Tu pedido se prepara en ${fulfillingName}, donde sí los tenemos. Podés retirarlo allí o pedir envío desde esa sucursal.`,
    );
  }

  // Ask for payment method if multiple options.
  if (activeMethods.length > 1) {
    // const methodNames = activeMethods.map((pm) => pm.payment_method.label).join(", ");
    // For now, use the first method. In production, ask the customer.
    // Store the available methods in context for later.
  }

  // Ask for pickup time if not provided.
  if (fulfillment === "PICKUP" && !pickupTime) {
    await deps.channel.sendText(phoneE164, "¿A qué hora retirás?");
    // Store pending state.
    await deps.database
      .update(schema.conversation)
      .set({ contextJson: { pendingOrderId: orderId, awaitingPickupTime: true } })
      .where(eq(schema.conversation.id, conversation.id));
    return;
  }

  // Show summary and ask for confirmation.
  const summary = await formatOrderSummary(deps.database, orderId);
  const methodLabel = activeMethods[0]?.payment_method.label ?? "Efectivo";

  await deps.channel.sendText(
    phoneE164,
    `Confirmo tu pedido:\n${summary}\nPago: ${methodLabel}\n¿Está todo bien? Respondé sí para confirmar.`,
  );

  await deps.database
    .update(schema.conversation)
    .set({ contextJson: { pendingOrderId: orderId, pendingConfirmation: true } })
    .where(eq(schema.conversation.id, conversation.id));
}

async function appendToConfirmedOrder(
  deps: CustomerDeps,
  phoneE164: string,
  conversationId: string,
  postOrder: PostOrderState,
  messageText: string,
): Promise<void> {
  const parsed = await parseCustomerOrderWithFallback(deps, phoneE164, messageText);
  if (!parsed) return;
  const mappedItems = await mapParsedItemsToProducts(deps.database, parsed.items);
  if (mappedItems.length === 0) {
    await deps.channel.sendText(
      phoneE164,
      `No pude identificar qué productos querés agregar al pedido #${postOrder.lastOrderNumber}. Escribime, por ejemplo, "agregame 1 kg de tomate".`,
    );
    return;
  }

  const items = mappedItems.map((item) => ({
    productId: item.productId,
    quantity: item.quantity,
    unit: item.unit,
  }));
  const validation = await validateOrder(deps.database, postOrder.fulfillingBranchId, items);
  if (!validation.valid) {
    await deps.channel.sendText(phoneE164, validation.errors.join("\n"));
    await void notifyStaffAboutIssue(
      deps.database,
      deps.channel,
      postOrder.fulfillingBranchId,
      validation.unavailableItems as string[],
    );
    return;
  }

  await modifyOrder(deps.database, postOrder.lastOrderId, {
    items: mappedItems.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      unit: item.unit,
      requestedText: item.productName,
    })),
    itemMode: "append",
  });
  if (validation.derivedBranchId) {
    await deps.database
      .update(schema.order)
      .set({ fulfillingBranchId: validation.derivedBranchId, derived: true })
      .where(eq(schema.order.id, postOrder.lastOrderId));
  }

  const summary = await formatOrderSummary(deps.database, postOrder.lastOrderId);
  await deps.channel.sendText(
    phoneE164,
    `Actualicé tu pedido #${postOrder.lastOrderNumber}. Te confirmo el resumen:\n${summary}\n¿Está todo bien? Respondé sí para confirmar.`,
  );
  await deps.database
    .update(schema.conversation)
    .set({
      contextJson: { pendingOrderId: postOrder.lastOrderId, pendingConfirmation: true },
    })
    .where(eq(schema.conversation.id, conversationId));
}

async function parseCustomerOrderWithFallback(
  deps: CustomerDeps,
  phoneE164: string,
  messageText: string,
): Promise<ParsedOrder | null> {
  try {
    return await parseCustomerOrder(
      deps.llmBaseUrl,
      deps.llmApiKey,
      deps.llmModel,
      messageText,
      deps.database,
      undefined,
      undefined,
      deps.llmThinkingLevel,
    );
  } catch {
    await deps.channel.sendText(
      phoneE164,
      "No pude procesar tu pedido. Intentá escribirlo de nuevo en unos segundos.",
    );
    return null;
  }
}

async function getDefaultBranch(db: Database): Promise<string> {
  const branches = await db
    .select()
    .from(schema.branch)
    .where(eq(schema.branch.active, true))
    .limit(1);
  return branches[0]?.id ?? "";
}

async function notifyStaffAboutIssue(
  db: Database,
  channel: WhatsAppChannel,
  branchId: string,
  unavailableProductIds: string[],
): Promise<void> {
  if (unavailableProductIds.length === 0) return;

  const assignments = await db
    .select()
    .from(schema.staffBranch)
    .where(eq(schema.staffBranch.branchId, branchId));

  const staffIds = assignments.map((a) => a.staffId);
  const staffMembers = await db.select().from(schema.staff).where(eq(schema.staff.active, true));
  const branchStaff = staffMembers.filter((s) => staffIds.includes(s.id));

  const productNames = await getProductNames(db, unavailableProductIds);

  for (const member of branchStaff) {
    try {
      await channel.sendText(
        member.phoneE164,
        `Faltante en pedido: ${productNames.join(", ")}. Revisá la disponibilidad.`,
      );
    } catch {
      console.error(`Failed to notify staff ${member.phoneE164}`);
    }
  }
}

async function getProductNames(db: Database, productIds: string[]): Promise<string[]> {
  if (productIds.length === 0) return [];
  const products = await db.select().from(schema.product);
  return productIds
    .map((id) => products.find((p) => p.id === id)?.officialName ?? id)
    .filter(Boolean);
}
