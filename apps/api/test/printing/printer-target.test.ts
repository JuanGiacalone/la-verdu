import { describe, expect, it } from "vitest";
import { normalizePrinterTarget, parsePrinterTarget } from "../../src/printing/target.js";

describe("printer target", () => {
  it("normalizes a host and port into one canonical target", () => {
    expect(normalizePrinterTarget("printer-sim", 9100)).toBe("tcp://printer-sim:9100");
    expect(normalizePrinterTarget("tcp://printer-sim:9100", 9100)).toBe("tcp://printer-sim:9100");
    expect(normalizePrinterTarget("tcp://127.0.0.1:9100", 9101)).toBe("tcp://127.0.0.1:9101");
  });

  it("keeps usb as a target without a port", () => {
    expect(normalizePrinterTarget("usb", 9100)).toBe("usb");
    expect(parsePrinterTarget("usb")).toEqual({ address: "usb", port: null });
  });

  it("parses stored targets without duplicating scheme or port", () => {
    expect(parsePrinterTarget("tcp://printer-sim:9100")).toEqual({
      address: "printer-sim",
      port: 9100,
    });
    expect(parsePrinterTarget(null)).toBeNull();
  });

  it("rejects empty hosts and invalid ports", () => {
    expect(() => normalizePrinterTarget("", 9100)).toThrow(/dirección/i);
    expect(() => normalizePrinterTarget("host", 0)).toThrow(/puerto/i);
    expect(() => normalizePrinterTarget("host", 70000)).toThrow(/puerto/i);
    expect(() => parsePrinterTarget("http://host:9100")).toThrow(/tcp|usb/i);
  });
});
