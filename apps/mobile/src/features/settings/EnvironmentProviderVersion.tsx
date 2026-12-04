import type { ServerProvider } from "@t3tools/contracts";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

export function EnvironmentProviderVersion({
  provider,
}: {
  readonly provider: Pick<ServerProvider, "installed" | "version" | "versionAdvisory">;
}) {
  const advisory = provider.versionAdvisory;
  const manual = advisory?.status === "behind_latest" && !advisory.canUpdate;
  const installed = provider.installed ? (provider.version ?? "Version unknown") : "Not installed";
  const nixManaged = advisory?.installSource === "nix";
  const latest = advisory?.latestVersion;

  return (
    <>
      <Text className="text-sm text-foreground-muted">
        {installed}
        {latest ? ` · ${nixManaged ? "Upstream" : "Latest"} ${latest}` : ""}
      </Text>
      {manual && nixManaged ? (
        <View className="gap-1 pt-1">
          <Text className="text-sm font-t3-medium text-foreground">Managed by Nix</Text>
          <Text className="text-sm text-foreground-muted">
            Nix may not have this version yet. On this machine, update your NixOS or Home Manager
            package source and apply the configuration, or upgrade the existing Nix profile entry.
            Then tap Refresh providers.
          </Text>
        </View>
      ) : manual ? (
        <Text className="text-sm text-foreground-muted">
          Update the existing installation on this environment’s machine, then tap Refresh
          providers.
        </Text>
      ) : null}
    </>
  );
}
