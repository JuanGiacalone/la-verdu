export type ConfigTab = "general" | "branches" | "staff" | "catalog";

export function parseConfigTab(value: string | null | undefined): ConfigTab {
  if (value === "branches" || value === "staff" || value === "catalog") return value;
  return "general";
}
