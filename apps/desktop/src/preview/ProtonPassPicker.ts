import type * as Electron from "electron";
import * as Schema from "effect/Schema";
import {
  AutofillUnavailable,
  needsAutofillHttpConfirmation,
  makeAutofill,
  type AutofillTarget,
} from "./ProtonPassAutofill.ts";
import { protonPassPickerHtml, runProtonPassPickerView } from "./ProtonPassPickerView.ts";
import {
  ProtonPassUnavailable,
  type ProtonLoginReference,
  type ProtonPassProvider,
} from "./ProtonPassCli.ts";

const PROTON_PASS_FOCUS_WORLD_ID = 391;

// WebContents.focus alone can leave the embedder's activeElement outside its webview.
export async function restoreAutofillWebviewFocus(
  owner: Electron.BrowserWindow,
  contents: Electron.WebContents,
) {
  const current = () =>
    !owner.isDestroyed() &&
    owner.isFocused() &&
    !contents.isDestroyed() &&
    contents.hostWebContents === owner.webContents;
  if (!current()) throw new AutofillUnavailable();
  const focused: unknown = await owner.webContents.executeJavaScript(`(() => {
    const matches = [...document.querySelectorAll('webview')].filter(element =>
      element.isConnected && element.ownerDocument === document &&
      typeof element.getWebContentsId === 'function' && element.getWebContentsId() === ${contents.id});
    if (matches.length !== 1 || document.visibilityState !== 'visible') return false;
    const webview = matches[0];
    webview.focus();
    return webview.isConnected && document.activeElement === webview;
  })()`);
  if (!current() || focused !== true) throw new AutofillUnavailable();
  contents.focus();
  if (!current() || !contents.isFocused()) throw new AutofillUnavailable();
  // On Wayland, an active guest can own document focus while its embedder reports false.
  // Verify the exact guest in an isolated JS world instead of asking the host document.
  const guestFocused: unknown = await contents.executeJavaScriptInIsolatedWorld(
    PROTON_PASS_FOCUS_WORLD_ID,
    [{ code: 'document.visibilityState === "visible" && document.hasFocus()' }],
  );
  if (guestFocused !== true || !current() || !contents.isFocused()) throw new AutofillUnavailable();
}
// A modal takes focus from its guest. Track the guest's lifecycle, not its focus.
export function watchProtonPassTarget(contents: Electron.WebContents) {
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  const navigate = (event: { isMainFrame: boolean }) => {
    if (event.isMainFrame) abort();
  };
  contents.on("did-start-navigation", navigate);
  contents.on("destroyed", abort);
  contents.on("render-process-gone", abort);
  contents.on("devtools-opened", abort);
  return {
    signal: lifetime.signal,
    dispose() {
      contents.off("did-start-navigation", navigate);
      contents.off("destroyed", abort);
      contents.off("render-process-gone", abort);
      contents.off("devtools-opened", abort);
    },
  };
}

// A Wayland compositor can report the parent focus event after the modal closes.
export async function waitForPickerOwnerFocus(owner: Electron.BrowserWindow, signal?: AbortSignal) {
  if (signal?.aborted || owner.isDestroyed() || owner.isMinimized()) return false;
  if (owner.isFocused()) return true;
  return new Promise<boolean>((resolve) => {
    const finish = (focused: boolean) => {
      clearTimeout(timeout);
      owner.off("focus", onFocus);
      owner.off("closed", onClosed);
      signal?.removeEventListener("abort", onClosed);
      resolve(focused);
    };
    const onFocus = () =>
      finish(!signal?.aborted && !owner.isDestroyed() && !owner.isMinimized() && owner.isFocused());
    const onClosed = () => finish(false);
    // @effect-diagnostics-next-line globalTimers:off -- Bounds the native Electron focus event outside an Effect fiber.
    const timeout = setTimeout(onClosed, 500);
    owner.on("focus", onFocus);
    owner.on("closed", onClosed);
    signal?.addEventListener("abort", onClosed, { once: true });
    if (signal?.aborted) onClosed();
    else if (owner.isFocused()) onFocus();
  });
}

export interface PickerLogin {
  readonly title: string;
  readonly vault: string;
  readonly linked: boolean;
}
export interface PickerData {
  readonly items: readonly PickerLogin[];
  readonly message: string;
  readonly searchingVaults?: true;
  readonly catalog?: "unavailable" | "partial";
}
export type PickerSelection =
  | { action: "fill" | "fill-once" | "remember" | "remove"; index: number }
  | { action: "resume" };

interface PickerUi {
  choose(
    target: AutofillTarget,
    data: Promise<PickerData>,
    initial: Promise<PickerData>,
    signal?: AbortSignal,
  ): Promise<PickerSelection | undefined>;
  confirmHttp(origin: string): Promise<boolean>;
  notice(message: string): Promise<void>;
  restoreFocus(): Promise<void>;
}
export function makeProtonPassPicker(
  provider: ProtonPassProvider,
  service: ReturnType<typeof makeAutofill>,
) {
  let open = false;
  return async (target: AutofillTarget, ui: PickerUi, lifetime?: AbortSignal) => {
    if (open || lifetime?.aborted || !target.current()) return;
    open = true;
    const listing = new AbortController();
    const listingSignal = lifetime ? AbortSignal.any([lifetime, listing.signal]) : listing.signal;
    try {
      const entries: { reference: ProtonLoginReference; linked: boolean }[] = [];
      const initial = Promise.withResolvers<PickerData>();
      const data = (async (): Promise<PickerData> => {
        const bound = await service.linked(target).catch(() => undefined);
        const items: PickerLogin[] = [];
        const indices = new Map<string, number>();
        const add = (reference: ProtonLoginReference, vault: string, linked: boolean) => {
          const key = JSON.stringify([reference.shareId, reference.itemId]);
          const existing = indices.get(key);
          const title = reference.title.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 160);
          if (existing !== undefined) {
            if (vault) items[existing] = { title, vault, linked: entries[existing]!.linked };
            return;
          }
          indices.set(key, items.length);
          items.push({ title, vault, linked });
          entries.push({ reference, linked });
        };
        for (const reference of bound ?? []) add(reference, "", true);
        let message = bound ? "" : "Saved logins could not be loaded.";
        initial.resolve({ items: [...items], message, searchingVaults: true });
        let catalog: PickerData["catalog"];
        let loadedVaults = 0;
        let failureMessage: string | undefined;
        try {
          const vaults = listingSignal.aborted ? [] : await provider.vaults(listingSignal);
          // Bound concurrent CLI processes even for accounts with many vaults.
          for (let offset = 0; offset < vaults.length; offset += 4) {
            if (listingSignal.aborted) break;
            const batch = vaults.slice(offset, offset + 4);
            const results = await Promise.allSettled(
              batch.map((vault) => provider.logins(vault.shareId, listingSignal)),
            );
            if (listingSignal.aborted) break;
            for (const [index, result] of results.entries()) {
              if (result.status === "rejected") {
                catalog = "partial";
                if (isProtonPassUnavailable(result.reason))
                  failureMessage ||= result.reason.message;
                continue;
              }
              loadedVaults++;
              const vault = batch[index]!.title.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 100);
              for (const reference of result.value) add(reference, vault, false);
            }
          }
          if (catalog) {
            if (loadedVaults === 0) catalog = "unavailable";
            message =
              catalog === "partial"
                ? "Some vaults could not be loaded."
                : failureMessage || "Could not load Proton Pass vaults.";
          }
        } catch (error) {
          catalog = "unavailable";
          message = isProtonPassUnavailable(error) ? error.message : "Could not load Proton Pass.";
        }
        return { items, message, ...(catalog ? { catalog } : {}) };
      })();
      const selection = await ui.choose(target, data, initial.promise, lifetime);
      listing.abort();
      if (lifetime?.aborted || !selection) return;
      if (selection.action === "resume") {
        await ui.restoreFocus();
        await service.clearAndResume(target);
        return;
      }
      const entry = Number.isSafeInteger(selection.index) ? entries[selection.index] : undefined;
      if (!entry) return;
      if ((selection.action === "remove" || selection.action === "fill") && !entry.linked) return;
      if (selection.action === "remember" && entry.linked) return;
      if (selection.action === "remove") {
        await ui.restoreFocus();
        await service.unlink(target, entry.reference);
        return;
      }
      await ui.restoreFocus();
      if (!target.current()) throw new AutofillUnavailable();
      const http = needsAutofillHttpConfirmation(target.origin);
      if (http) {
        if (!(await ui.confirmHttp(target.origin)) || lifetime?.aborted) return;
        await ui.restoreFocus();
      }
      if (selection.action === "fill-once") {
        await service.fillOnce(target, entry.reference, http ? target.origin : undefined);
        return;
      }
      if (selection.action === "remember") {
        const selected = await service.link(target, async () => entry.reference);
        if (!selected) return;
      }
      await service.fill(target, entry.reference, http ? target.origin : undefined);
    } catch (error) {
      if (lifetime?.aborted) return;
      await ui.notice(
        isProtonPassUnavailable(error)
          ? error.message
          : "Proton Pass couldn't fill this page. Focus a login field and try again. If sharing is paused, clear the login fields before resuming.",
      );
    } finally {
      listing.abort();
      open = false;
    }
  };
}
const isProtonPassUnavailable = Schema.is(ProtonPassUnavailable);

export function makeNativeProtonPassPickerUi(
  owner: Electron.BrowserWindow,
  native: Pick<typeof Electron, "BrowserWindow" | "dialog" | "nativeTheme">,
  restoreFocus: () => Promise<void>,
): PickerUi {
  return {
    restoreFocus,
    async choose(target, data, initial, signal) {
      if (signal?.aborted || owner.isDestroyed() || !owner.isFocused()) return;
      const picker = new native.BrowserWindow({
        width: 478,
        height: 458,
        parent: owner,
        modal: true,
        title: "Proton Pass · Crew",
        frame: false,
        show: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        backgroundColor: native.nativeTheme.shouldUseDarkColors ? "#171719" : "#ffffff",
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          devTools: false,
          partition: "crew-proton-pass-picker",
        },
      });
      picker.setContentProtection(true);
      const contents = picker.webContents;
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-frame-navigate", (event) => event.preventDefault());
      const closed = new Promise<undefined>((resolve) =>
        picker.once("closed", () => resolve(undefined)),
      );
      const execute = (code: string) => contents.executeJavaScript(code);
      const dismiss = () => {
        if (!picker.isDestroyed()) picker.destroy();
      };
      signal?.addEventListener("abort", dismiss, { once: true });
      try {
        await picker.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(protonPassPickerHtml)}`,
        );
        if (picker.isDestroyed()) return;
        const origin = JSON.stringify(target.origin);
        await execute(
          `globalThis.picker = (${runProtonPassPickerView.toString()})(${origin}, ${target.privateEntry}, ${needsAutofillHttpConfirmation(target.origin)}); void 0`,
        );
        picker.show();
        const load = (loaded: PickerData) => {
          if (!picker.isDestroyed())
            return execute(`globalThis.picker.load(${JSON.stringify(loaded)})`);
        };
        void initial
          .then(load)
          .then(() => data)
          .then(load)
          .catch(() => {
            if (!picker.isDestroyed()) picker.destroy();
          });
        const selected = await Promise.race([
          closed,
          execute("globalThis.picker.promise").catch(() => undefined),
        ]);
        if (signal?.aborted || !selected || picker.isDestroyed() || !picker.isFocused()) return;
        picker.destroy();
        if (owner.isDestroyed() || owner.isMinimized()) return;
        owner.focus();
        if (!(await waitForPickerOwnerFocus(owner, signal)) || signal?.aborted) return;
        return selected as PickerSelection;
      } finally {
        signal?.removeEventListener("abort", dismiss);
        dismiss();
      }
    },
    async confirmHttp(origin) {
      if (owner.isDestroyed() || !owner.isFocused()) return false;
      const { response } = await native.dialog.showMessageBox(owner, {
        type: "warning",
        title: "Unencrypted login",
        message: "Fill this login over HTTP?",
        detail: `${origin}\n\nThis connection is not encrypted. Anyone who can monitor or modify it may be able to read your password when it is sent.`,
        buttons: ["Cancel", "Fill over HTTP"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    },
    async notice(message) {
      if (!owner.isDestroyed() && owner.isFocused())
        await native.dialog.showMessageBox(owner, { type: "info", message, buttons: ["OK"] });
    },
  };
}
