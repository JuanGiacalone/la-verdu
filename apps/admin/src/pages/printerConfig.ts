import type { PrinterDefaults } from "../api/types.js";

export interface PrinterTarget {
  address: string;
  port: number | null;
}

export interface EffectivePrinterTarget extends PrinterTarget {
  target: string;
  source: ".env" | "Base de datos";
}

const STORED_TARGET_PATTERN = /^tcp:\/\/([A-Za-z0-9._-]+):(\d+)$/i;

export function parsePrinterTarget(value: string | null | undefined): PrinterTarget | null {
  if (!value?.trim()) return null;
  const target = value.trim();
  if (target.toLowerCase() === "usb") return { address: "usb", port: null };

  const match = target.match(STORED_TARGET_PATTERN);
  const address = match?.[1];
  const port = match?.[2];
  if (!address || !port) {
    throw new Error("Destino de impresora inválido: use tcp://host:puerto o usb");
  }
  return { address, port: Number(port) };
}

export function deriveEffectivePrinterTarget(
  storedTarget: string | null | undefined,
  defaults: PrinterDefaults,
): EffectivePrinterTarget {
  const override = parsePrinterTarget(storedTarget);
  if (override) {
    return {
      ...override,
      target: override.address === "usb" ? "usb" : `tcp://${override.address}:${override.port}`,
      source: "Base de datos",
    };
  }

  const fallback = parsePrinterTarget(defaults.printerAddress);
  if (!fallback) throw new Error("No hay una impresora predeterminada configurada");
  return {
    ...fallback,
    target: fallback.address === "usb" ? "usb" : `tcp://${fallback.address}:${fallback.port}`,
    source: ".env",
  };
}
