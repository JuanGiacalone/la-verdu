import { describe, expect, it } from "vitest";
import { deriveEffectivePrinterTarget, parsePrinterTarget } from "../src/pages/printerConfig.js";

const defaults = {
  printerAddress: "tcp://192.168.1.40:9100",
  printerPort: 9100,
};

describe("parsePrinterTarget", () => {
  it("parses a canonical TCP target into its editable address and port", () => {
    expect(parsePrinterTarget(" tcp://printer-sucursal.local:9101 ")).toEqual({
      address: "printer-sucursal.local",
      port: 9101,
    });
  });

  it("parses USB and empty targets", () => {
    expect(parsePrinterTarget("USB")).toEqual({ address: "usb", port: null });
    expect(parsePrinterTarget(null)).toBeNull();
    expect(parsePrinterTarget("  ")).toBeNull();
  });

  it("rejects values that are not canonical printer targets", () => {
    expect(() => parsePrinterTarget("http://printer.local:9100")).toThrow(
      "Destino de impresora inválido: use tcp://host:puerto o usb",
    );
    expect(() => parsePrinterTarget("printer.local:9100")).toThrow(
      "Destino de impresora inválido: use tcp://host:puerto o usb",
    );
  });
});

describe("deriveEffectivePrinterTarget", () => {
  it("uses the main app defaults and labels .env as the source without an override", () => {
    expect(deriveEffectivePrinterTarget(null, defaults)).toEqual({
      address: "192.168.1.40",
      port: 9100,
      target: "tcp://192.168.1.40:9100",
      source: ".env",
    });
  });

  it("uses the branch override and labels Base de datos as the source", () => {
    expect(deriveEffectivePrinterTarget("tcp://10.0.0.8:9200", defaults)).toEqual({
      address: "10.0.0.8",
      port: 9200,
      target: "tcp://10.0.0.8:9200",
      source: "Base de datos",
    });
  });

  it("keeps a USB override effective without a port", () => {
    expect(deriveEffectivePrinterTarget("usb", defaults)).toEqual({
      address: "usb",
      port: null,
      target: "usb",
      source: "Base de datos",
    });
  });
});
