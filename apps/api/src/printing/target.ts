export interface ParsedPrinterTarget {
  readonly address: string;
  readonly port: number | null;
}

const TARGET_PATTERN = /^(?:tcp:\/\/)?([A-Za-z0-9._-]+)(?::(\d+))?$/i;
const STORED_PATTERN = /^tcp:\/\/([A-Za-z0-9._-]+):(\d+)$/i;

function parsePort(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const port = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Puerto de impresora inválido: debe estar entre 1 y 65535");
  }
  return port;
}

/** Converts a host/port pair into the single value stored in branch.printer_address. */
export function normalizePrinterTarget(
  address: string,
  port: number | string | null | undefined,
): string {
  const text = address.trim();
  if (text.toLowerCase() === "usb") return "usb";
  if (!text) throw new Error("Dirección de impresora requerida");

  const match = text.match(TARGET_PATTERN);
  if (!match) {
    throw new Error("Dirección de impresora inválida: use host, host:puerto o tcp://host:puerto");
  }

  const host = match[1];
  if (!host) throw new Error("Dirección de impresora requerida");

  const explicitPort = parsePort(port);
  const embeddedPort = parsePort(match[2]);
  const resolvedPort = explicitPort ?? embeddedPort;
  if (!resolvedPort) throw new Error("Puerto de impresora requerido");

  return `tcp://${host}:${resolvedPort}`;
}

/** Reads the stored canonical target for display and validation. */
export function parsePrinterTarget(value: string | null | undefined): ParsedPrinterTarget | null {
  if (!value?.trim()) return null;
  const text = value.trim();
  if (text.toLowerCase() === "usb") return { address: "usb", port: null };

  const match = text.match(STORED_PATTERN);
  const host = match?.[1];
  const port = match?.[2];
  if (!host || !port) {
    throw new Error("Destino de impresora inválido: use tcp://host:puerto o usb");
  }
  return { address: host, port: Number(port) };
}
