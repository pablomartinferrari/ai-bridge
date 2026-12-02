import { describe, expect, it } from "vitest";
import { newFeatureId, slugify } from "../src/ids.js";

describe("ids", () => {
  it("slugifies a request", () => {
    expect(slugify("Add a Health-Check endpoint!")).toBe("add-a-health-check-endpoint");
  });

  it("builds a unique feature id", () => {
    const id = newFeatureId("Add health check");
    expect(id).toMatch(/^add-health-check-[0-9a-f]{8}$/);
  });
});
