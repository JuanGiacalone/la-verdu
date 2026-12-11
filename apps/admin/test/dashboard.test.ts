import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Order } from "../src/api/types.js";
import {
  groupRecentOrdersByDay,
  RecentOrdersTable,
  selectRecentOrders,
} from "../src/pages/DashboardPage.js";

function order(id: string, createdAt: string, status: Order["status"] = "CONFIRMED"): Order {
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
    status,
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

describe("RecentOrdersTable", () => {
  it("muestra la fecha y el estado en español, sin columna Total", () => {
    const orders = [
      order("order-1", "2026-03-10T10:00:00.000Z", "CONFIRMED"),
      order("order-2", "2026-03-11T11:30:00.000Z", "DRAFT"),
      order("order-3", "2026-03-12T12:30:00.000Z", "CANCELLED"),
    ];

    const html = renderToStaticMarkup(
      createElement(RecentOrdersTable, { orders, customers: [], branches: [] }),
    );

    expect(html).toContain("Fecha");
    expect(html).toMatch(/\d{2}\/\d{2}\/2026/);
    expect(html).not.toContain("Total");
    expect(html).toContain("confirmado");
    expect(html).toContain("borrador");
    expect(html).toContain("cancelado");
    expect(html).not.toContain("cancelled");
  });

  it("separa los pedidos de hoy y ayer con encabezados", () => {
    const today = new Date();
    const at = (daysAgo: number, hour: number) =>
      new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - daysAgo,
        hour,
      ).toISOString();
    const orders = [order("order-101", at(0, 10)), order("order-102", at(1, 18))];

    const html = renderToStaticMarkup(
      createElement(RecentOrdersTable, { orders, customers: [], branches: [] }),
    );

    const todayHeader = html.indexOf(">Hoy<");
    const yesterdayHeader = html.indexOf(">Ayer<");
    expect(todayHeader).toBeGreaterThan(-1);
    expect(yesterdayHeader).toBeGreaterThan(todayHeader);
    expect(html.indexOf(">101<")).toBeGreaterThan(todayHeader);
    expect(html.indexOf(">101<")).toBeLessThan(yesterdayHeader);
    expect(html.indexOf(">102<")).toBeGreaterThan(yesterdayHeader);
  });
});

describe("groupRecentOrdersByDay", () => {
  it("agrupa por día en Hoy, Ayer y fecha, conservando el orden descendente", () => {
    const orders = [
      order("order-4", "2026-03-12T13:00:00"),
      order("order-1", "2026-03-12T09:00:00"),
      order("order-2", "2026-03-11T20:00:00"),
      order("order-3", "2026-03-09T09:00:00"),
    ];

    expect(groupRecentOrdersByDay(orders, new Date(2026, 2, 12, 15, 0, 0))).toEqual([
      { label: "Hoy", orders: [orders[0], orders[1]] },
      { label: "Ayer", orders: [orders[2]] },
      { label: "09/03/2026", orders: [orders[3]] },
    ]);
  });
});
