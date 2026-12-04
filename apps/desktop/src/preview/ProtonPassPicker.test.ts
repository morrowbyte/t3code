import { expect, it, vi } from "vite-plus/test";
import * as NodeVM from "node:vm";
import * as NodeEvents from "node:events";
import {
  makeNativeProtonPassPickerUi,
  makeProtonPassPicker,
  restoreAutofillWebviewFocus,
  watchProtonPassTarget,
  waitForPickerOwnerFocus,
} from "./ProtonPassPicker.ts";
import { makeAutofill, type AutofillTarget, type LinkedLogin } from "./ProtonPassAutofill.ts";
import { ProtonPassUnavailable } from "./ProtonPassCli.ts";
import type { PickerData, PickerSelection } from "./ProtonPassPicker.ts";

const login = { shareId: "work", itemId: "switch", title: "Switch East" };
const setup = (origin: string, linked = false) => {
  const order: string[] = [];
  let entries: readonly LinkedLogin[] = linked
    ? [{ ...login, origin, partition: "persist:p" }]
    : [];
  const provider = {
    vaults: vi.fn(async () => [
      { shareId: "personal", title: "Personal" },
      { shareId: "work", title: "Infrastructure" },
    ]),
    logins: vi.fn(async (vault: string, _signal?: AbortSignal) =>
      vault === "work" ? [login] : [],
    ),
    credentials: vi.fn(async () => {
      order.push("read");
      return { username: "test-user", password: "test-password" };
    }),
  };
  const target: AutofillTarget = {
    origin,
    partition: "persist:p",
    privateEntry: true,
    current: () => true,
    holdPrivate: () => () => {},
    assertPrivate: () => {},
    enterPrivate: async () => {
      order.push("private");
    },
    fill: async () => {
      order.push("fill");
    },
    clearAndResume: vi.fn(async () => {}),
  };
  const service = makeAutofill(provider, {
    read: async () => entries,
    write: async (value) => {
      entries = value;
      order.push("write");
    },
  });
  const ui = {
    choose: vi.fn(
      async (
        _target: AutofillTarget,
        data: Promise<PickerData>,
      ): Promise<PickerSelection | undefined> => {
        expect((await data).items).toEqual([
          { title: login.title, vault: "Infrastructure", linked },
        ]);
        expect(provider.credentials).not.toHaveBeenCalled();
        return { action: linked ? "fill" : "remember", index: 0 };
      },
    ),
    confirmHttp: vi.fn(async (_origin: string) => {
      order.push("confirm");
      return true;
    }),
    notice: vi.fn(async (_message: string) => {}),
    restoreFocus: vi.fn(async () => {}),
  };
  return { order, provider, target, service, ui, open: makeProtonPassPicker(provider, service) };
};
it.each([false, true])(
  "confirms the exact HTTP origin before reading or linking (already linked: %s)",
  async (linked) => {
    const { open, target, ui, order } = setup("http://switch.test:8080", linked);
    await open(target, ui);
    expect(ui.confirmHttp).toHaveBeenCalledWith(target.origin);
    expect(order).toEqual(
      linked
        ? ["confirm", "private", "read", "fill"]
        : ["confirm", "private", "write", "private", "read", "fill"],
    );
  },
);
it("cancelling the HTTP confirmation leaves fields, links and sharing alone", async () => {
  const { open, target, ui, provider, service, order } = setup("http://switch.test");
  ui.confirmHttp.mockResolvedValueOnce(false);
  await open(target, ui);
  expect(provider.credentials).not.toHaveBeenCalled();
  expect(await service.linked(target)).toEqual([]);
  expect(target.clearAndResume).not.toHaveBeenCalled();
  expect(order).toEqual([]);
});
it("fills an unlinked login privately without writing a link", async () => {
  const { open, target, ui, service, order } = setup("https://switch.test");
  ui.choose.mockImplementationOnce(async (_target, data) => {
    await data;
    return { action: "fill-once", index: 0 };
  });
  await open(target, ui);
  expect(order).toEqual(["private", "read", "fill"]);
  expect(await service.linked(target)).toEqual([]);
});

it("still requires HTTP confirmation for a one-time fill", async () => {
  const { open, target, ui, provider, service } = setup("http://switch.test:8080");
  ui.confirmHttp.mockResolvedValueOnce(false);
  ui.choose.mockImplementationOnce(async (_target, data) => {
    await data;
    return { action: "fill-once", index: 0 };
  });
  await open(target, ui);
  expect(ui.confirmHttp).toHaveBeenCalledWith(target.origin);
  expect(provider.credentials).not.toHaveBeenCalled();
  expect(await service.linked(target)).toEqual([]);
});

it("does not fill if the tab navigates while the picker is open", async () => {
  const { open, target, ui, provider } = setup("https://switch.test", true);
  let current = true;
  target.current = () => current;
  ui.choose.mockImplementationOnce(async (_target, data) => {
    await data;
    current = false;
    return { action: "fill", index: 0 };
  });
  await open(target, ui);
  expect(provider.credentials).not.toHaveBeenCalled();
  expect(ui.notice).toHaveBeenCalledOnce();
});
it("browses across vaults without resolving a password, even if a vault is locked", async () => {
  const { open, target, ui, provider } = setup("https://switch.test");
  provider.logins.mockRejectedValueOnce(ProtonPassUnavailable.new("locked"));
  ui.choose.mockImplementationOnce(async (_target, data) => {
    expect(await data).toEqual({
      items: [{ title: login.title, vault: "Infrastructure", linked: false }],
      message: "Some vaults could not be loaded.",
      catalog: "partial",
    });
    return;
  });
  await open(target, ui);
  expect(provider.credentials).not.toHaveBeenCalled();
  expect(ui.confirmHttp).not.toHaveBeenCalled();
});
it("removes the Crew link without deleting, filling or resuming", async () => {
  const { open, target, ui, provider, service } = setup("https://switch.test", true);
  ui.choose.mockImplementationOnce(async (_target, data) => {
    await data;
    return { action: "remove", index: 0 };
  });
  await open(target, ui);
  expect(await service.linked(target)).toEqual([]);
  expect(provider.credentials).not.toHaveBeenCalled();
  expect(target.clearAndResume).not.toHaveBeenCalled();
});
it("keeps clear and resume reachable independently of a locked vault", async () => {
  const { open, target, ui, provider } = setup("http://switch.test");
  provider.vaults.mockRejectedValueOnce(ProtonPassUnavailable.new("locked"));
  ui.choose.mockResolvedValueOnce({ action: "resume" });
  await open(target, ui);
  expect(target.clearAndResume).toHaveBeenCalledOnce();
  expect(provider.credentials).not.toHaveBeenCalled();
  expect(ui.confirmHttp).not.toHaveBeenCalled();
});
it("focuses only the exact owned host webview and rejects missing document focus", async () => {
  const document = {
    activeElement: null as unknown,
    hasFocus: () => false,
    visibilityState: "visible",
    querySelectorAll: (_selector: string) => [other, selected],
  };
  const selected = {
    isConnected: true,
    ownerDocument: document,
    getWebContentsId: () => 42,
    focus: () => {
      document.activeElement = selected;
    },
  };
  const other = { ...selected, getWebContentsId: () => 43, focus: vi.fn() };
  const host = {
    executeJavaScript: async (code: string) => NodeVM.runInNewContext(code, { document }),
  };
  const owner = {
    isDestroyed: () => false,
    isFocused: () => true,
    webContents: host,
  } as unknown as Electron.BrowserWindow;
  const contents = {
    id: 42,
    isDestroyed: () => false,
    isFocused: () => true,
    hostWebContents: host,
    focus: vi.fn(),
    executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
  };
  await restoreAutofillWebviewFocus(owner, contents as unknown as Electron.WebContents);
  expect(document.activeElement).toBe(selected);
  expect(other.focus).not.toHaveBeenCalled();
  expect(contents.focus).toHaveBeenCalledOnce();
  contents.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(false);
  await expect(
    restoreAutofillWebviewFocus(owner, contents as unknown as Electron.WebContents),
  ).rejects.toThrow();
  expect(contents.focus).toHaveBeenCalledTimes(2);
});

it("watches the guest, ignores frame navigation, and detaches its lifecycle listeners", () => {
  const guest = new NodeEvents.EventEmitter();
  const watch = watchProtonPassTarget(guest as unknown as Electron.WebContents);
  guest.emit("did-start-navigation", { isMainFrame: false });
  expect(watch.signal.aborted).toBe(false);
  guest.emit("did-start-navigation", { isMainFrame: true });
  expect(watch.signal.aborted).toBe(true);
  watch.dispose();
  expect(guest.eventNames()).toEqual([]);
});

it("closes the native picker when the target is destroyed and cancels in-flight metadata listing", async () => {
  const { open, target, provider } = setup("https://switch.test");
  const guest = new NodeEvents.EventEmitter();
  const lifetime = watchProtonPassTarget(guest as unknown as Electron.WebContents);
  const started = Promise.withResolvers<void>();
  const interrupted = vi.fn();
  provider.logins.mockImplementation(async (_vault, signal) => {
    expect(signal?.aborted).toBe(false);
    started.resolve();
    return new Promise((resolve) => {
      signal?.addEventListener(
        "abort",
        () => {
          interrupted();
          resolve([]);
        },
        { once: true },
      );
    });
  });
  const shown = Promise.withResolvers<void>();
  const rendererSelection = Promise.withResolvers<never>();
  const destroyed = vi.fn();
  class NativePicker extends NodeEvents.EventEmitter {
    private closed = false;
    webContents = {
      setWindowOpenHandler() {},
      on() {},
      executeJavaScript(code: string) {
        return code === "globalThis.picker.promise" ? rendererSelection.promise : Promise.resolve();
      },
    };
    setContentProtection() {}
    async loadURL() {}
    show() {
      shown.resolve();
    }
    isDestroyed() {
      return this.closed;
    }
    isFocused() {
      return true;
    }
    destroy() {
      this.closed = true;
      destroyed();
      this.emit("closed");
    }
  }
  const owner = { isDestroyed: () => false, isFocused: () => true };
  const native = { BrowserWindow: NativePicker, nativeTheme: { shouldUseDarkColors: false } };
  const restoreFocus = vi.fn(async () => {});
  const result = open(
    target,
    makeNativeProtonPassPickerUi(
      owner as Electron.BrowserWindow,
      native as unknown as Parameters<typeof makeNativeProtonPassPickerUi>[1],
      restoreFocus,
    ),
    lifetime.signal,
  );
  try {
    await Promise.all([shown.promise, started.promise]);
    guest.emit("destroyed");
    await result;
    expect(destroyed).toHaveBeenCalledOnce();
    expect(interrupted).toHaveBeenCalledTimes(2);
    expect(restoreFocus).not.toHaveBeenCalled();
    expect(provider.credentials).not.toHaveBeenCalled();
  } finally {
    lifetime.dispose();
  }
});

it("lets the compositor restore native owner focus before returning the picker selection", async () => {
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    isMinimized: () => false,
    isFocused: vi.fn(() => false),
  });
  const result = waitForPickerOwnerFocus(owner as unknown as Electron.BrowserWindow);
  expect(owner.listenerCount("focus")).toBe(1);
  owner.isFocused.mockReturnValue(true);
  owner.emit("focus");
  await expect(result).resolves.toBe(true);
  expect(owner.eventNames()).toEqual([]);
});

it("fails closed if the compositor never returns focus to the owner", async () => {
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    isMinimized: () => false,
    isFocused: () => false,
  });
  vi.useFakeTimers();
  try {
    const result = waitForPickerOwnerFocus(owner as unknown as Electron.BrowserWindow);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe(false);
    expect(owner.eventNames()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("discards focus regained after the target navigated during modal handoff", async () => {
  const guest = new NodeEvents.EventEmitter();
  const target = watchProtonPassTarget(guest as unknown as Electron.WebContents);
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    isMinimized: () => false,
    isFocused: vi.fn(() => false),
  });
  const result = waitForPickerOwnerFocus(owner as unknown as Electron.BrowserWindow, target.signal);
  guest.emit("did-start-navigation", { isMainFrame: true });
  owner.isFocused.mockReturnValue(true);
  owner.emit("focus");
  await expect(result).resolves.toBe(false);
  expect(owner.eventNames()).toEqual([]);
  target.dispose();
});

it.each(["missing", "locked"] as const)(
  "keeps %s distinct from an empty catalog",
  async (state) => {
    const { open, target, ui, provider } = setup("https://switch.test");
    const unavailable = ProtonPassUnavailable.new(state);
    provider.vaults.mockRejectedValueOnce(unavailable);
    ui.choose.mockImplementationOnce(async (_target, data) => {
      expect(await data).toEqual({
        items: [],
        message: unavailable.message,
        catalog: "unavailable",
      });
      return;
    });
    await open(target, ui);
    expect(provider.credentials).not.toHaveBeenCalled();
  },
);
