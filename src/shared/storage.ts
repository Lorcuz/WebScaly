import { EMPTY, normalizeConfiguration, type Configuration } from "./settings";
export const STORAGE_KEY = "webscalyConfig";
/**
 * The stored configuration. A read that fails (storage unavailable, or a configuration written by a newer
 * version) gives the empty configuration, which is fine for display; `strict` callers that write back or
 * reconcile get the error instead, so a failed read never replaces the saved websites with an empty list.
 */
export async function readConfiguration(strict = false): Promise<Configuration> {
  const storage = globalThis.chrome?.storage;
  try {
    const value = storage
      ? (await storage.local.get(STORAGE_KEY))[STORAGE_KEY]
      : JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    const safe = value ? normalizeConfiguration(value) : structuredClone(EMPTY);
    if (value?.version === 1) await writeConfiguration(safe);
    return safe;
  } catch (e) {
    if (strict) throw e;
    return structuredClone(EMPTY);
  }
}
export async function writeConfiguration(config: Configuration): Promise<void> {
  const safe = normalizeConfiguration(config);
  if (globalThis.chrome?.storage)
    await chrome.storage.local.set({ [STORAGE_KEY]: safe });
  else localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
}
