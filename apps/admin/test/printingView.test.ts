import { describe, expect, it } from "vitest";
import { parsePrintPreview } from "../src/pages/printingView.js";

describe("parsePrintPreview", () => {
  it("extracts the order number and customer without the order-count suffix", () => {
    const preview = [
      "             LA VERDU - SUC. CENTRO",
      "------------------------------------------------",
      "PEDIDO #1042                                  VERSION 2",
      "01/11/2026 10:32",
      "Cliente: Maria Gomez (pedido #3)",
      "Entrega: DOMICILIO - Av. Siempreviva 742",
      "Pago: TRANSFERENCIA",
      "Estado: A COBRAR",
    ].join("\n");

    expect(parsePrintPreview(preview)).toEqual({
      orderNumber: "1042",
      customerName: "Maria Gomez",
      deliveryAddress: "Av. Siempreviva 742",
    });
  });

  it("joins delivery address lines wrapped by the print renderer", () => {
    const preview = [
      "PEDIDO #1042",
      "Cliente: Maria Gomez (NUEVO)",
      "Entrega: DOMICILIO - Av. Siempreviva 742, De",
      "partamento 4B",
      "Pago: EFECTIVO",
    ].join("\n");

    expect(parsePrintPreview(preview)).toEqual({
      orderNumber: "1042",
      customerName: "Maria Gomez",
      deliveryAddress: "Av. Siempreviva 742, Departamento 4B",
    });
  });

  it("returns an honest empty result for a missing or incomplete preview", () => {
    expect(parsePrintPreview(null)).toEqual({
      orderNumber: null,
      customerName: null,
      deliveryAddress: null,
    });
    expect(parsePrintPreview("Entrega: RETIRA 11:30\nPago: EFECTIVO\n")).toEqual({
      orderNumber: null,
      customerName: null,
      deliveryAddress: null,
    });
  });
});
