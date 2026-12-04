import { afterEach, expect, it } from "vite-plus/test";

import { protonPassPickerHtml, runProtonPassPickerView } from "./ProtonPassPickerView.ts";

const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

afterEach(() => {
  document.body.replaceChildren();
  if (scrollIntoView)
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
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
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  expect(search.getAttribute("aria-activedescendant")).toBe(rows()[1]?.id);
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const once = document.querySelector<HTMLButtonElement>("#fill-once")!;
  expect(document.activeElement).toBe(once);
  expect(document.querySelector("#review-title")?.textContent).toBe("Zürich Secondary");
  const repeat = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    repeat: true,
  });
  expect(once.dispatchEvent(repeat)).toBe(false);
  once.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe("zurich operations");
  expect(search.getAttribute("aria-activedescendant")).toBe(rows()[1]?.id);
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  once.click();
  await expect(picker.promise).resolves.toEqual({ action: "fill-once", index: 551 });
});

it.each([
  { linked: true, action: "fill" },
  { linked: false, action: "remember" },
] as const)(
  "returns $action only after the appropriate user gesture",
  async ({ linked, action }) => {
    const viewDocument = new DOMParser().parseFromString(protonPassPickerHtml, "text/html");
    document.body.replaceChildren(...viewDocument.body.childNodes);
    const picker = runProtonPassPickerView("https://example.test", false, false);
    picker.load({ items: [{ title: "Test", vault: "Personal", linked }], message: "" });
    document.querySelector<HTMLButtonElement>('[role="option"]')!.click();
    if (!linked) document.querySelector<HTMLButtonElement>("#remember")!.click();
    await expect(picker.promise).resolves.toEqual({ action, index: 0 });
  },
);

it("ranks exact titles above linked partial or vault-only matches across 550+ entries", async () => {
  const viewDocument = new DOMParser().parseFromString(protonPassPickerHtml, "text/html");
  document.body.replaceChildren(...viewDocument.body.childNodes);
  const picker = runProtonPassPickerView("https://example.test", false, false);
  picker.load({
    items: [
      ...Array.from({ length: 550 }, (_, index) => ({
        title: `GitHub candidate ${index}`,
        vault: "Personal",
        linked: false,
      })),
      { title: "01 GitHub staging", vault: "Personal", linked: true },
      { title: "02 Internal runner", vault: "GitHub", linked: true },
      { title: "GitHub", vault: "Work", linked: false },
      { title: "GitHub", vault: "Home", linked: false },
      { title: "GitHub", vault: "Shared", linked: true },
    ],
    message: "",
  });
  const titles = () => [...document.querySelectorAll(".row-title")].map((row) => row.textContent);
  expect(titles()[0]).toBe("01 GitHub staging");
  const search = document.querySelector<HTMLInputElement>("#search")!;
  search.value = " GitHub  ";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(titles()).toHaveLength(80);
  expect(titles().slice(0, 3)).toEqual(["GitHub", "GitHub", "GitHub"]);
  const vaults = [...document.querySelectorAll(".row-vault")].map((row) => row.textContent);
  expect(vaults.slice(0, 3)).toEqual(["Linked in Crew · Shared", "Home", "Work"]);
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await expect(picker.promise).resolves.toEqual({ action: "fill", index: 554 });
});

it("clears a no-match query with Escape without closing the picker", async () => {
  const viewDocument = new DOMParser().parseFromString(protonPassPickerHtml, "text/html");
  document.body.replaceChildren(...viewDocument.body.childNodes);
  const picker = runProtonPassPickerView("https://example.test", false, false);
  picker.load({ items: [{ title: "Test", vault: "Personal", linked: true }], message: "" });
  const search = document.querySelector<HTMLInputElement>("#search")!;
  const clear = document.querySelector<HTMLButtonElement>("#clear-search")!;
  search.value = "mistyped";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(clear.hidden).toBe(false);
  expect(document.querySelector("#empty")?.textContent).toContain("No matches");
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(search.value).toBe("");
  expect(document.activeElement).toBe(search);
  expect(clear.hidden).toBe(true);
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await expect(picker.promise).resolves.toEqual({ action: "fill", index: 0 });
});

it("does not mistake an unavailable catalog for an empty vault and keeps private recovery visible", async () => {
  const viewDocument = new DOMParser().parseFromString(protonPassPickerHtml, "text/html");
  document.body.replaceChildren(...viewDocument.body.childNodes);
  const picker = runProtonPassPickerView("https://example.test", true, false);
  picker.load({ items: [], message: "Sign in to Proton Pass CLI.", catalog: "unavailable" });
  expect(document.querySelector("#status")?.textContent).toBe("Proton Pass vaults unavailable");
  expect(document.querySelector("#message")?.textContent).toBe("Sign in to Proton Pass CLI.");
  expect(document.querySelector<HTMLElement>("#empty")?.hidden).toBe(true);
  const resume = document.querySelector<HTMLButtonElement>("#resume")!;
  expect(resume.hidden).toBe(false);
  resume.click();
  await expect(picker.promise).resolves.toEqual({ action: "resume" });
});

it.each([false, true])(
  "ranks the finished catalog without overriding deliberate navigation (%s)",
  async (navigated) => {
    const viewDocument = new DOMParser().parseFromString(protonPassPickerHtml, "text/html");
    document.body.replaceChildren(...viewDocument.body.childNodes);
    const picker = runProtonPassPickerView("https://example.test", false, false);
    const linked = [
      { title: "GitHub Archive", vault: "Personal", linked: true },
      { title: "GitHub Staging", vault: "Personal", linked: true },
    ];
    picker.load({ items: linked, message: "", searchingVaults: true });
    const search = document.querySelector<HTMLInputElement>("#search")!;
    search.value = "github";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const key = (key: string) =>
      search.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: () => {},
    });
    if (navigated) key("ArrowDown");
    picker.load({
      items: [...linked, { title: "GitHub", vault: "Personal", linked: false }],
      message: "",
    });
    const highlighted = document.getElementById(search.getAttribute("aria-activedescendant")!);
    expect(highlighted?.querySelector(".row-title")?.textContent).toBe(
      navigated ? "GitHub Staging" : "GitHub",
    );
    key("Enter");
    if (!navigated) {
      expect(document.querySelector("#review-title")?.textContent).toBe("GitHub");
      document.querySelector<HTMLButtonElement>("#fill-once")!.click();
    }
    await expect(picker.promise).resolves.toEqual(
      navigated ? { action: "fill", index: 1 } : { action: "fill-once", index: 2 },
    );
  },
);
