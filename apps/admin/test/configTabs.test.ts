import { describe, expect, it } from "vitest";
import { parseConfigTab } from "../src/pages/configTabs.js";

describe("parseConfigTab", () => {
  it("defaults to the general panel for a missing or unknown tab", () => {
    expect(parseConfigTab(null)).toBe("general");
    expect(parseConfigTab("")).toBe("general");
    expect(parseConfigTab("unknown")).toBe("general");
  });

  it("accepts the branches, staff, and catalog tabs", () => {
    expect(parseConfigTab("branches")).toBe("branches");
    expect(parseConfigTab("staff")).toBe("staff");
    expect(parseConfigTab("catalog")).toBe("catalog");
  });
});
