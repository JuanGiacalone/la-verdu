import { describe, expect, it } from "vitest";
import type { Order } from "../src/api/types.js";
import { selectRecentOrders } from "../src/pages/DashboardPage.js";

function order(id: string, createdAt: string): Order {
  return {
    id,
    orderNumber: Number(id.replace("order-", "")),
    customerId: `customer-${id}`,
    preferredBranchId: null,
    fulfillingBranchId: "branch-centro",
    derived: false,
    fulfillment: "DELIVERY",
    pickupTime: null,
    deliveryAddressSnapshot: null,
    deliveryTime: null,
    paymentMethodId: null,
    paymentStatus: null,
    prepStatus: null,
    notes: null,
    status: "CONFIRMED",
    version: 1,
    source: "CUSTOMER",
    createdByStaffId: null,
    waMessageId: null,
    confirmedAt: createdAt,
    cancelledAt: null,
    createdAt,
    updatedAt: createdAt,
  };
}

describe("selectRecentOrders", () => {
  it("returns the five newest orders without mutating the API response", () => {
    const orders = [
      order("order-3", "2026-03-10T10:00:00.000Z"),
      order("order-6", "2026-03-13T10:00:00.000Z"),
      order("order-1", "2026-03-08T10:00:00.000Z"),
      order("order-5", "2026-03-12T10:00:00.000Z"),
      order("order-2", "2026-03-09T10:00:00.000Z"),
      order("order-4", "2026-03-11T10:00:00.000Z"),
    ];
    const originalOrder = [...orders];

    expect(selectRecentOrders(orders).map((recentOrder) => recentOrder.id)).toEqual([
      "order-6",
      "order-5",
      "order-4",
      "order-3",
      "order-2",
    ]);
    expect(orders).toEqual(originalOrder);
  });
});
