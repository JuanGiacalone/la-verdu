export interface PrintPreviewDetails {
  orderNumber: string | null;
  customerName: string | null;
  deliveryAddress: string | null;
}

const CUSTOMER_PREFIX = "Cliente: ";
const DELIVERY_PREFIX = "Entrega: DOMICILIO - ";

export function parsePrintPreview(previewText: string | null): PrintPreviewDetails {
  if (!previewText) {
    return { orderNumber: null, customerName: null, deliveryAddress: null };
  }

  const lines = previewText.split(/\r?\n/);
  const orderLine = lines.find((line) => line.startsWith("PEDIDO #"));
  const customerLine = lines.find((line) => line.startsWith(CUSTOMER_PREFIX));
  const deliveryIndex = lines.findIndex((line) => line.startsWith(DELIVERY_PREFIX));

  let deliveryAddress: string | null = null;
  const deliveryLine = lines[deliveryIndex];
  if (deliveryLine !== undefined) {
    const addressParts = [deliveryLine.slice(DELIVERY_PREFIX.length)];
    for (const line of lines.slice(deliveryIndex + 1)) {
      if (line.startsWith("Pago:")) break;
      addressParts.push(line);
    }
    deliveryAddress = addressParts.join("").trim() || null;
  }

  const customerName =
    customerLine
      ?.slice(CUSTOMER_PREFIX.length)
      .replace(/ \((?:NUEVO|pedido #\d+)\)$/, "")
      .trim() || null;

  return {
    orderNumber: orderLine?.match(/^PEDIDO #(\d+)/)?.[1] ?? null,
    customerName,
    deliveryAddress,
  };
}
