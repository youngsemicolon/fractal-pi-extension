import { describe, expect, it } from "vitest";
import { FRACTAL_STATUSES } from "../src/types.ts";

describe("types", () => {
  it("exports the four fractal statuses", () => {
    expect(FRACTAL_STATUSES).toEqual(["succeeded", "failed", "max_iterations", "interrupted"]);
  });

  it("each status is accessible as a const tuple member", () => {
    for (const status of FRACTAL_STATUSES) {
      expect(typeof status).toBe("string");
    }
    expect(FRACTAL_STATUSES).toHaveLength(4);
  });
});
