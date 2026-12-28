import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

// `npm run package` reads every store asset named in scripts/release-files.mjs; a name left over from a
// renamed screenshot made the packaging step fail with ENOENT.
it("every store asset the release scripts expect exists in the repository", async () => {
  const source = await readFile("scripts/release-files.mjs", "utf8");
  const list = /storeAssetNames\s*=\s*\[([\s\S]*?)\]/.exec(source)?.[1] ?? "";
  const names = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  expect(names.length).toBeGreaterThan(5);
  const missing = names.filter((n) => !existsSync(`docs/store/assets/${n}`));
  expect(missing).toEqual([]);
});

// The store Description is pasted from docs/store/description.txt; CHROMEWEBSTORE.md carries the same text.
it("the store description matches its copy, names every interface language and states the licenses exactly", async () => {
  const [description, store, readme, notices] = await Promise.all(
    ["docs/store/description.txt", "CHROMEWEBSTORE.md", "README.md", "THIRD_PARTY_NOTICES.md"].map((f) => readFile(f, "utf8")),
  );
  expect(store).toContain(description.trimEnd());
  expect(description.length).toBeLessThan(16000);
  const { LOCALES } = await import("../../src/shared/settings-core");
  expect(description).toContain(`${LOCALES.length} languages`);
  for (const language of ["English", "German", "Spanish", "French", "Italian", "Japanese", "Korean", "Polish", "Portuguese",
    "Romanian", "Russian", "Turkish", "Chinese"])
    expect(description, language).toContain(language);
  // No blanket licensing label for the whole package: WebScaly's own code is MIT, the FSRCNNX material LGPL-3.0-or-later.
  expect(description).not.toMatch(/open[- ]source/i);
  for (const text of [description, readme]) {
    expect(text).toContain("MIT License");
    expect(text).toContain("LGPL-3.0-or-later");
  }
  expect(notices).toMatch(/MIT license/i);
  expect(notices).toContain("LGPL");
  expect(readme).toContain("Polish");
  expect(readme).toContain("Turkish");
});
