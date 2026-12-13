import { describe, expect, it } from "vitest";
import { promised } from "./promised";

describe("promised", () => {
  it("resolves to what the work returns", async () => {
    await expect(promised(() => 42)).resolves.toBe(42);
  });

  it("rejects, rather than throwing, when the work throws", async () => {
    let call: Promise<never> | undefined;
    expect(() => {
      call = promised(() => {
        throw new Error("no issue #7");
      });
    }).not.toThrow();
    await expect(call).rejects.toThrow("no issue #7");
  });
});
