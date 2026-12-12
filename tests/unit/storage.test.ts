import { afterEach, expect, test, vi } from "vitest";
import { readConfiguration } from "../../src/shared/storage";
import { EMPTY } from "../../src/shared/settings";

afterEach(() => vi.unstubAllGlobals());

test("an unreadable configuration reads as empty for display, but strict readers that write back get the error", async () => {
  const set = vi.fn();
  // Written by a newer version this build cannot read.
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ webscalyConfig: { version: 3, sites: [] } }), set } } });
  expect(await readConfiguration()).toEqual(EMPTY);
  await expect(readConfiguration(true)).rejects.toThrow();
  // Storage itself failing.
  vi.stubGlobal("chrome", { storage: { local: { get: async () => Promise.reject(new Error("storage unavailable")), set } } });
  expect(await readConfiguration()).toEqual(EMPTY);
  await expect(readConfiguration(true)).rejects.toThrow("storage unavailable");
  expect(set).not.toHaveBeenCalled();
});
