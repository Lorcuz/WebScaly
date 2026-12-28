// WebScaly's own dropdown (src/ui/dropdown.tsx) in Settings, as an interface preview on the Vite server: the
// select-only combobox pattern (keys, mouse, light dismiss), the top-layer menu that flips above its trigger
// near the bottom of the window, and frame generation's hardware advice beside it.
import { test, expect, type Page } from "@playwright/test";
import { listboxOf, pick, pickedValue } from "./dropdown";

const open = async (page: Page, width = 1600, height = 900) => {
  await page.setViewportSize({ width, height });
  await page.goto("/options.html");
  await expect(page.getByRole("heading", { name: "Enhancement", level: 1 })).toBeVisible();
};

test("no native select is left on the Settings, Setup or compatibility player pages", async ({ page }) => {
  for (const path of ["/options.html", "/options.html?section=Behavior", "/setup.html", "/viewer.html"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("select"), path).toHaveCount(0);
  }
});

test("the dropdown follows the combobox pattern with the keyboard", async ({ page }) => {
  await open(page);
  const box = page.getByRole("combobox", { name: "Output height limit", exact: true });
  await box.scrollIntoViewIfNeeded();
  await expect(box).toHaveAttribute("aria-haspopup", "listbox");
  await expect(box).toHaveAttribute("aria-expanded", "false");
  const list = await listboxOf(box);
  await expect(list).toHaveAttribute("role", "listbox");
  await expect(list).toBeHidden();
  const before = await pickedValue(box);
  expect(before).toBe("1080");
  await box.focus();
  // ArrowDown opens on the chosen option; focus stays on the trigger, which points at the active option.
  await page.keyboard.press("ArrowDown");
  await expect(box).toHaveAttribute("aria-expanded", "true");
  await expect(list).toBeVisible();
  const active = async () => page.locator(`[id="${await box.getAttribute("aria-activedescendant")}"]`);
  await expect(await active()).toHaveAttribute("data-value", "1080");
  await expect(box).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(await active()).toHaveAttribute("data-value", "1440");
  await page.keyboard.press("End");
  await expect(await active()).toHaveAttribute("data-value", "2160");
  await page.keyboard.press("Home");
  await expect(await active()).toHaveAttribute("data-value", "720");
  // Escape closes without a change.
  await page.keyboard.press("Escape");
  await expect(box).toHaveAttribute("aria-expanded", "false");
  await expect(list).toBeHidden();
  expect(await pickedValue(box)).toBe("1080");
  await expect(box).toBeFocused();
  // Enter on an option chooses it.
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(box).toHaveAttribute("aria-expanded", "false");
  await expect(box).toHaveText("1440p");
  expect(await pickedValue(box)).toBe("1440");
  await expect(list.locator('[aria-selected="true"]')).toHaveCount(1);
});

test("the dropdown opens with the mouse and closes on a press outside or a scroll behind it", async ({ page }) => {
  await open(page);
  const box = page.getByRole("combobox", { name: "Skip sharp videos", exact: true });
  await box.scrollIntoViewIfNeeded();
  await box.click();
  const list = await listboxOf(box);
  await expect(list).toBeVisible();
  // The menu is at least as wide as its trigger and lies against it.
  const [b, l] = [(await box.boundingBox())!, (await list.boundingBox())!];
  expect(l.width).toBeGreaterThanOrEqual(b.width - 1);
  expect(Math.abs(l.y - (b.y + b.height)) < 8 || Math.abs(l.y + l.height - b.y) < 8).toBe(true);
  await page.mouse.click(5, 880);
  await expect(list).toBeHidden();
  await box.click();
  await expect(list).toBeVisible();
  await page.locator(".enh-controls").evaluate((c) => c.scrollBy({ top: 40 }));
  await expect(list).toBeHidden();
  // Choosing with the mouse.
  await pick(box, "720");
  await expect(box).toContainText("720");
});

test("near the bottom of a short window the menu opens above its trigger and stays inside the window", async ({ page }) => {
  await open(page, 1100, 620);
  const box = page.getByRole("combobox", { name: "Output height limit", exact: true });
  await box.scrollIntoViewIfNeeded();
  // Put the trigger near the window's bottom edge.
  await page.evaluate(() => {
    const t = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Output height limit"]')!;
    window.scrollBy(0, t.getBoundingClientRect().bottom - innerHeight + 40);
  });
  const b = (await box.boundingBox())!;
  expect(b.y + b.height).toBeGreaterThan(620 - 80);
  await box.click();
  const list = await listboxOf(box);
  await expect(list).toBeVisible();
  await expect(list).toHaveAttribute("data-side", "up");
  const l = (await list.boundingBox())!;
  expect(l.y).toBeGreaterThanOrEqual(0);
  expect(l.y + l.height).toBeLessThanOrEqual(b.y + 1);
  await page.keyboard.press("Escape");
});

test("content growing above an open menu (scroll anchoring) leaves it open; scrolling the page closes it", async ({ page }) => {
  // Stacked layout: the preview sits above the settings. Its caption gains a line when the preview reports its
  // graphics backend (late on a slow first load), Chrome's scroll anchoring scrolls the page to keep the controls
  // still, and that scroll event used to close a menu opened a moment before (dropdown.spec.ts:84 failed so).
  await open(page, 1100, 620);
  const box = page.getByRole("combobox", { name: "Output height limit", exact: true });
  await box.scrollIntoViewIfNeeded();
  await box.click();
  const list = await listboxOf(box);
  await expect(list).toBeVisible();
  const before = await page.evaluate(() => scrollY);
  const triggerBefore = (await box.boundingBox())!;
  await page.evaluate(async () => {
    const caption = document.querySelector<HTMLElement>(".screen .caption")!;
    caption.append(document.createElement("br"), "One more line");
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  // The page scrolled by itself (anchoring) and the trigger stayed where it was: the menu stays open.
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(before);
  expect(Math.abs((await box.boundingBox())!.y - triggerBefore.y)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(100);
  await expect(list).toBeVisible();
  await expect(box).toHaveAttribute("aria-expanded", "true");
  // A scroll that moves the trigger still closes it.
  await page.mouse.wheel(0, 120);
  await expect(list).toBeHidden();
});

test("frame generation shows the graphics card advice, and the hardware notice while it is on", async ({ page }) => {
  await open(page);
  const card = page.locator("section", { has: page.locator("#fg-title") });
  const advisor = card.getByRole("group", { name: "Your graphics card" });
  await advisor.scrollIntoViewIfNeeded();
  await expect(advisor).toBeVisible();
  // A known card names its model and a fit; anything else says so instead of guessing.
  await expect(advisor.locator(".gpu-name")).toHaveText(/\S/);
  const tier = await advisor.getAttribute("data-tier");
  expect(["top", "high", "mid", "entry", "low", "unknown"]).toContain(tier);
  if (tier === "unknown") await expect(advisor.locator(".gpu-name")).toHaveText("Unrecognized graphics card");
  await expect(card.getByRole("note")).toHaveCount(0);
  await card.getByRole("radiogroup", { name: "Multiplier", exact: true }).getByRole("radio", { name: "2×", exact: true }).check({ force: true });
  await expect(card.getByRole("note")).toHaveText("Real-time frame generation needs a reasonably capable graphics card and computer.");
});
