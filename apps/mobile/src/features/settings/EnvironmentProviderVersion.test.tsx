import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { EnvironmentProviderVersion } from "./EnvironmentProviderVersion";
import { canUpdateEnvironmentProvider } from "./environment-maintenance";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

const fixture: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-07-24T12:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};
const versionAdvisory = {
  status: "behind_latest",
  currentVersion: "1.0.0",
  latestVersion: "1.1.0",
  updateCommand: null,
  canUpdate: false,
  checkedAt: null,
  message: null,
} satisfies NonNullable<ServerProvider["versionAdvisory"]>;

describe("mobile provider version information", () => {
  it("explains the confirmed Nix owner and the existing status refresh without offering an updater", () => {
    const provider = {
      ...fixture,
      versionAdvisory: { ...versionAdvisory, installSource: "nix" as const },
    };
    const screen = renderToStaticMarkup(<EnvironmentProviderVersion provider={provider} />);

    expect(screen).toContain("1.0.0 · Upstream 1.1.0");
    expect(screen).not.toContain("Latest 1.1.0");
    expect(screen).toContain("Managed by Nix");
    expect(screen).toContain("Nix may not have this version yet");
    expect(screen).toContain("NixOS or Home Manager");
    expect(screen).toContain("Nix profile entry");
    expect(screen).toContain("Refresh providers");
    expect(canUpdateEnvironmentProvider(provider)).toBe(false);
  });

  it("keeps the generic fallback for older and unmanaged environments", () => {
    const screen = renderToStaticMarkup(
      <EnvironmentProviderVersion provider={{ ...fixture, versionAdvisory }} />,
    );

    expect(screen).toContain("Latest 1.1.0");
    expect(screen).toContain("Update the existing installation");
    expect(screen).not.toContain("Nix");
  });

  it("does not show manual guidance for an install that Crew can update", () => {
    const provider = {
      ...fixture,
      versionAdvisory: { ...versionAdvisory, canUpdate: true, updateCommand: "fixture upgrade" },
    };
    const screen = renderToStaticMarkup(<EnvironmentProviderVersion provider={provider} />);

    expect(screen).toContain("Latest 1.1.0");
    expect(screen).not.toContain("Refresh providers");
    expect(canUpdateEnvironmentProvider(provider)).toBe(true);
  });
});
