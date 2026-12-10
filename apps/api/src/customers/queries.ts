import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";

type CustomerIdentity = Pick<typeof schema.customer.$inferSelect, "id" | "name">;
type CustomerOrder = Pick<
  typeof schema.order.$inferSelect,
  "orderNumber" | "fulfillment" | "pickupTime" | "deliveryTime" | "prepStatus"
>;

const NO_CONFIRMED_ORDER =
  "Todavía no tenés un pedido confirmado. Si querés, decime qué productos necesitás y te ayudo a armarlo.";

function normalize(message: string): string {
  return message
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isNameQuery(normalized: string): boolean {
  return /\b(?:como me llamo|cual es mi nombre|decime mi nombre|sabes mi nombre)\b/.test(
    normalized,
  );
}

function isOrderStatusQuery(normalized: string): boolean {
  if (!/\b(?:mi|el|del|este|ese)\s+pedido\b/.test(normalized)) return false;

  const hasOrderRequest =
    /\b(?:quiero|quisiera|necesito|me gustaria|pedime|dame|haceme|armame|preparame|traeme|mandame)\b/.test(
      normalized,
    );
  const hasInformationRequest =
    /\b(?:quiero|quisiera|necesito|me gustaria)\s+(?:saber|consultar|preguntar)\b/.test(normalized);
  if (hasOrderRequest && !hasInformationRequest) return false;

  return (
    /\b(?:cuando|a que hora)\s+(?:me\s+|nos\s+)?(?:llega|llegan|recibo|entrega|entregan)\b/.test(
      normalized,
    ) ||
    /\b(?:donde esta|estado de|estado del|seguimiento de|seguimiento del|como va|como viene|que paso con|ya salio)\b/.test(
      normalized,
    )
  );
}

function isGreeting(normalized: string): boolean {
  const text = normalized.replace(/[¡!¿?.,;:]/g, "").trim();
  return /^(?:hola|buenas|buenos dias|buenas tardes|buenas noches)(?: [a-zñ]+)?$/.test(text);
}

function formatTime(value: string): string {
  return value.slice(0, 5);
}

function formatOrderStatus(order: CustomerOrder): string {
  let status = "está confirmado";
  if (order.prepStatus === "PENDING") {
    status = "está confirmado y pendiente de preparación";
  } else if (order.prepStatus === "IN_PREPARATION") {
    status = "se está preparando";
  } else if (order.prepStatus === "READY") {
    status = order.fulfillment === "PICKUP" ? "está listo para retirar" : "está listo";
  } else if (order.prepStatus === "DELIVERED") {
    status = "figura como entregado";
  }

  const base = `Tu pedido #${order.orderNumber} ${status}.`;
  if (order.prepStatus === "DELIVERED") return base;

  if (order.fulfillment === "PICKUP") {
    return order.pickupTime
      ? `${base} Horario de retiro: ${formatTime(order.pickupTime)}.`
      : `${base} Todavía no tiene un horario de retiro cargado.`;
  }

  return order.deliveryTime
    ? `${base} Horario de entrega: ${formatTime(order.deliveryTime)}.`
    : `${base} Todavía no tiene un horario de entrega cargado.`;
}

async function findLatestConfirmedOrder(
  database: Database,
  customerId: string,
): Promise<CustomerOrder | undefined> {
  const rows = await database
    .select({
      orderNumber: schema.order.orderNumber,
      fulfillment: schema.order.fulfillment,
      pickupTime: schema.order.pickupTime,
      deliveryTime: schema.order.deliveryTime,
      prepStatus: schema.order.prepStatus,
    })
    .from(schema.order)
    .where(and(eq(schema.order.customerId, customerId), eq(schema.order.status, "CONFIRMED")))
    .orderBy(desc(schema.order.confirmedAt), desc(schema.order.orderNumber))
    .limit(1);
  return rows[0];
}

/**
 * Answers high-confidence customer queries directly, without sending the catalog to an LLM.
 * Returns null when the message should continue through the normal order flow.
 */
export async function answerCustomerQuery(
  database: Database,
  customer: CustomerIdentity,
  message: string,
): Promise<string | null> {
  const normalized = normalize(message);

  if (isNameQuery(normalized)) {
    return customer.name
      ? `Tu nombre registrado es ${customer.name}.`
      : "Todavía no tengo tu nombre registrado. ¿Cómo te llamás?";
  }

  if (isOrderStatusQuery(normalized)) {
    const order = await findLatestConfirmedOrder(database, customer.id);
    return order ? formatOrderStatus(order) : NO_CONFIRMED_ORDER;
  }

  if (isGreeting(normalized)) {
    const name = customer.name ? `, ${customer.name}` : "";
    return `¡Hola${name}! ¿Querés hacer un pedido o consultar por uno que ya hiciste?`;
  }

  return null;
}
