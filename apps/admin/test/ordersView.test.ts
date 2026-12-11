import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Customer, Order } from "../src/api/types.js";
import { OrdersTable } from "../src/pages/OrdersPage.js";

function order(id: string, createdAt: string, overrides: Partial<Order> = {}): Order {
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
    paymentStatus: "TO_COLLECT",
    prepStatus: "PENDING",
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
    ...overrides,
  };
}

function customer(id: string, name: string | null, addressText: string | null): Customer {
  return {
    id,
    phoneE164: "+5491100000000",
    name,
    addressText,
    usualFulfillment: "DELIVERY",
    preferredBranchId: null,
    consentAt: null,
    orderCount: 1,
    createdAt: "2026-03-01T10:00:00",
    updatedAt: "2026-03-01T10:00:00",
  };
}

function renderOrders(orders: Order[], customers: Customer[], now = new Date(2026, 2, 12, 15)) {
  return renderToStaticMarkup(
    createElement(OrdersTable, {
      orders,
      customers,
      now,
      onCancel: () => undefined,
      onPayment: () => undefined,
      onPrep: () => undefined,
    }),
  );
}

describe("OrdersTable", () => {
  it("muestra el nombre y prioriza el snapshot sobre la dirección registrada", () => {
    const orders = [
      order("order-1", "2026-03-12T10:00:00", {
        deliveryAddressSnapshot: "Av. Snapshot 100",
      }),
      order("order-2", "2026-03-12T11:00:00"),
    ];
    const customers = [
      customer("customer-order-1", "Ana Snapshot", "Dirección registrada 200"),
      customer("customer-order-2", "Bruno Registrado", "Calle Registrada 300"),
    ];

    const html = renderOrders(orders, customers);

    expect(html).toContain(
      '<td class="p-2 font-semibold">Ana Snapshot</td><td class="p-2">Av. Snapshot 100</td>',
    );
    expect(html).toContain(
      '<td class="p-2 font-semibold">Bruno Registrado</td><td class="p-2">Calle Registrada 300</td>',
    );
    expect(html).not.toContain("Dirección registrada 200");
  });

  it("muestra un marcador honesto cuando falta la dirección o el cliente", () => {
    const orders = [
      order("order-3", "2026-03-12T10:00:00"),
      order("order-4", "2026-03-12T11:00:00"),
    ];
    const customers = [customer("customer-order-3", "Carla Sin Dirección", null)];

    const html = renderOrders(orders, customers);

    expect(html).toContain(
      '<td class="p-2 font-semibold">Carla Sin Dirección</td><td class="p-2">—</td>',
    );
    expect(html).toContain('<td class="p-2 font-semibold">—</td><td class="p-2">—</td>');
  });

  it("separa los pedidos con Hoy, Ayer y una fecha fija para días anteriores", () => {
    const orders = [
      order("order-10", "2026-03-12T10:00:00"),
      order("order-11", "2026-03-11T18:00:00"),
      order("order-12", "2026-03-09T09:00:00"),
    ];

    const html = renderOrders(orders, []);
    const todayHeader = html.indexOf(">Hoy<");
    const yesterdayHeader = html.indexOf(">Ayer<");
    const olderHeader = html.indexOf(">09/03/2026<");

    expect(todayHeader).toBeGreaterThan(-1);
    expect(yesterdayHeader).toBeGreaterThan(todayHeader);
    expect(olderHeader).toBeGreaterThan(yesterdayHeader);
    expect(html.indexOf(">10</td>")).toBeGreaterThan(todayHeader);
    expect(html.indexOf(">10</td>")).toBeLessThan(yesterdayHeader);
    expect(html.indexOf(">11</td>")).toBeGreaterThan(yesterdayHeader);
    expect(html.indexOf(">11</td>")).toBeLessThan(olderHeader);
    expect(html.indexOf(">12</td>")).toBeGreaterThan(olderHeader);
  });

  it("conserva los detalles y controles de acciones del pedido", () => {
    const html = renderOrders(
      [
        order("order-20", "2026-03-12T10:30:00", {
          status: "CONFIRMED",
          fulfillment: "PICKUP",
          paymentStatus: "PAID",
          prepStatus: "READY",
          version: 3,
        }),
      ],
      [],
    );

    expect(html).toContain(">CONFIRMED</td>");
    expect(html).toContain(">PICKUP</td>");
    expect(html).toContain(">3</td>");
    expect(html).toContain('<option value="PAID" selected="">Pagado</option>');
    expect(html).toContain('<option value="READY" selected="">Listo</option>');
    expect(html).toContain(">Cancelar</button>");
    expect(html).toContain(new Date("2026-03-12T10:30:00").toLocaleString());
  });
});
