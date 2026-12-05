import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const { Children, fixture, permissionAtom, preferencesAtom } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  fixture: {
    registered: true,
    ready: false,
    alert: vi.fn(),
    subscribers: new Set<() => void>(),
  },
  permissionAtom: {},
  preferencesAtom: {},
}));

vi.mock("react-native", () => ({ Platform: { OS: "android" }, Linking: {} }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("expo-notifications", () => ({}));
vi.mock("@effect/atom-react", () => ({
  useAtomSet: () => () => {},
  useAtomValue: (key: unknown) =>
    key === permissionAtom ? "enabled" : AsyncResult.success({ liveActivitiesEnabled: true }),
}));
vi.mock("../../lib/permissionStatusAtom", () => ({
  makePermissionStatusAtom: () => permissionAtom,
}));
vi.mock("../../lib/runtime", () => ({
  runtime: {
    runPromiseExit: () => Promise.resolve({ _tag: "Success", value: { type: "granted" } }),
  },
}));
vi.mock("../../state/session", () => ({ readEnvironmentScope: () => false }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: preferencesAtom,
  updateMobilePreferencesAtom: {},
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useSavedRemoteConnections: () => ({ savedConnectionsById: {} }),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: fixture.alert }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./components/SettingsRow", () => ({ SettingsRow: () => null }));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({
    label,
    value,
    disabled,
    onValueChange,
  }: {
    label: string;
    value: boolean;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    >
      {label}
    </button>
  ),
}));
vi.mock("../agent-awareness/capabilities", () => ({ supportsAgentAwarenessPush: () => true }));
vi.mock("../agent-awareness/androidNotifications", () => ({
  supportsAndroidLiveUpdateSettings: () => false,
  openAndroidLiveUpdateSettings: vi.fn(),
}));
vi.mock("../agent-awareness/liveActivityPreferences", () => ({
  setLiveActivityUpdatesEnabled: vi.fn(),
}));
vi.mock("../agent-awareness/notificationPermissions", async () => {
  const Effect = await import("effect/Effect");
  return { requestAgentNotificationPermission: Effect.succeed({ type: "granted" }) };
});
vi.mock("../agent-awareness/remoteRegistration", async () => {
  const Effect = await import("effect/Effect");
  return {
    agentAwarenessNotificationsReady: () => fixture.ready,
    getAgentAwarenessRegistrationStatus: () => (fixture.registered ? "registered" : "failed"),
    subscribeAgentAwarenessRegistrationStatus: (listener: () => void) => {
      fixture.subscribers.add(listener);
      return () => fixture.subscribers.delete(listener);
    },
    refreshAgentAwarenessRegistration: () => Effect.void,
  };
});
vi.mock("../cloud/managedRelayState", () => ({ refreshManagedRelayEnvironments: vi.fn() }));
vi.mock("../cloud/publicConfig", () => ({
  hasCloudPublicConfig: () => true,
  resolveRelayClerkTokenOptions: vi.fn(),
}));

import { SettingsNotificationsRouteScreen } from "./SettingsNotificationsRouteScreen";

const host = document.createElement("main");
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
document.body.appendChild(host);
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  fixture.subscribers.clear();
  fixture.ready = false;
  fixture.registered = true;
  fixture.alert.mockClear();
});
async function render() {
  root = createRoot(host);
  await act(async () => root?.render(<SettingsNotificationsRouteScreen />));
  const switches = [...host.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
  return {
    alerts: switches.find((button) => button.textContent === "Device Notifications")!,
    live: switches.find((button) =>
      ["Ongoing Agent Activity", "Live Activity Updates"].includes(button.textContent ?? ""),
    )!,
  };
}
it("does not enable Device Notifications without a push token, even with live activity registered", async () => {
  const { alerts, live } = await render();
  expect(alerts.getAttribute("aria-checked")).toBe("false");
  expect(live.getAttribute("aria-checked")).toBe("true");
  await act(async () => {
    fixture.ready = true;
    fixture.subscribers.forEach((subscriber) => subscriber());
  });
  expect(alerts.getAttribute("aria-checked")).toBe("true");
});
it("describes the missing push connection rather than an unsuccessful device registration", async () => {
  const { alerts } = await render();
  await act(async () => alerts.click());
  expect(fixture.alert).toHaveBeenCalledWith(
    "Notifications aren't ready yet",
    "Notification permission is on. Reopen Crew to retry the push connection.",
  );
});
it("retains a distinct report if the device could not register", async () => {
  fixture.registered = false;
  const { alerts } = await render();
  await act(async () => alerts.click());
  expect(fixture.alert).toHaveBeenCalledWith(
    "Couldn't finish enabling notifications",
    "Notification access was granted, but this device could not be registered with T3 Connect. Notifications will start once registration succeeds.",
  );
});
