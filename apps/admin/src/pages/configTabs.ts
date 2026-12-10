export type ConfigTab = "general" | "branches" | "staff";

export function parseConfigTab(value: string | null | undefined): ConfigTab {
  if (value === "branches" || value === "staff") return value;
  return "general";
}
