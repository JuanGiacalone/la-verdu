import { describe, expect, it } from "vitest";
import { type CustomerOrder, formatOrderEta } from "../../src/customers/queries.js";

const order: CustomerOrder = {
  orderNumber: 12,
  fulfillingBranchId: "branch-centro",
  fulfillment: "DELIVERY",
  pickupTime: null,
  deliveryTime: "19:00:00",
  prepStatus: null,
};

describe("formatOrderEta", () => {
  it("uses Spanish delivery ranges and the regular-call caveat", () => {
    const message = formatOrderEta(order, "+5491100009999");

    expect(message).toContain("después de las 12:00 (mediodía), 14:00 y 16:30");
    expect(message).toContain("llamada telefónica común (no WhatsApp) al +5491100009999");
  });
});
