import { afterEach, expect, it } from "vite-plus/test";

import { protonPassPickerHtml, runProtonPassPickerView } from "./ProtonPassPickerView.ts";

afterEach(() => {
  document.body.replaceChildren();
});

it("finds logins outside the initially rendered rows and selects the exact match by keyboard", async () => {
  const viewDocument = new DOMParser().parseFromString(protonPassPickerHtml, "text/html");
  document.body.replaceChildren(...viewDocument.body.childNodes);
  const picker = runProtonPassPickerView("https://example.test", true, false);
  picker.load({
    items: [
      ...Array.from({ length: 550 }, (_, index) => ({
        title: `Entry ${index}`,
        vault: "Personal",
        linked: false,
      })),
      { title: "Zürich Primary", vault: "Operations", linked: false },
      { title: "Zürich Secondary", vault: "Operations", linked: false },
      { title: "Already linked", vault: "Shared", linked: true },
    ],
    message: "",
  });

  const search = document.querySelector<HTMLInputElement>("#search")!;
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(document.activeElement).toBe(search);
  expect(rows()).toHaveLength(40);
  expect(rows()[0]?.textContent).toContain("Already linked");

  search.value = "zurich operations";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(rows().map((row) => row.querySelector(".row-title")?.textContent)).toEqual([
    "Zürich Primary",
    "Zürich Secondary",
  ]);
  // jsdom has no layout or scrolling; in Chromium the highlighted option is also scrolled into view.
  Object.defineProperty(rows()[1], "scrollIntoView", { value: () => {} });
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  expect(search.getAttribute("aria-activedescendant")).toBe(rows()[1]?.id);
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await expect(picker.promise).resolves.toEqual({ action: "fill", index: 551 });
});
