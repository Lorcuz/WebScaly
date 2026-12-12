// Drives WebScaly's own dropdown (src/ui/dropdown.tsx, dropdown-dom.ts): a button with role="combobox" and a
// listbox in the top layer. Playwright's selectOption works only on native <select> elements.
import { expect, type Locator } from "@playwright/test";

/** The listbox a combobox controls (present in the DOM while closed, shown only while open). */
export const listboxOf = async (combobox: Locator) =>
  combobox.page().locator(`[id="${await combobox.getAttribute("aria-controls")}"]`);

/**
 * Opens the dropdown, chooses the option with this value and checks that the menu closed. The trigger is found
 * again by the listbox it controls, since a choice (the language menu) can change its accessible name.
 */
export async function pick(combobox: Locator, value: string) {
  const controls = await combobox.getAttribute("aria-controls");
  await combobox.click();
  await expect(combobox).toHaveAttribute("aria-expanded", "true");
  const list = await listboxOf(combobox);
  await expect(list).toBeVisible();
  await list.locator(`[role="option"][data-value="${value}"]`).click();
  await expect(combobox.page().locator(`[aria-controls="${controls}"]`)).toHaveAttribute("aria-expanded", "false");
  await expect(list).toBeHidden();
}

/** The value of the option marked selected. */
export async function pickedValue(combobox: Locator) {
  return (await listboxOf(combobox)).locator('[role="option"][aria-selected="true"]').getAttribute("data-value");
}
