import { expect, type Locator } from "@playwright/test";

// Fixture files are short enough to fit in CodeMirror's rendered viewport.
export async function code(box: Locator) {
  await box.waitFor();
  return (await box.locator(".cm-line").allTextContents()).join("\n");
}
export async function replaceCode(box: Locator, text: string) {
  await expect(box).toBeEditable();
  await box.click();
  await box.press("ControlOrMeta+a");
  await box.page().keyboard.insertText(text);
  await expect.poll(() => code(box)).toBe(text);
}
