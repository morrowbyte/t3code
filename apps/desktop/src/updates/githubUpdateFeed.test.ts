import * as NodeModule from "node:module";

import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { describe, expect, it } from "vite-plus/test";

type ProviderArgs = ConstructorParameters<typeof GitHubProvider>;

// electron-updater's own dependency, which apps/desktop does not declare.
const updaterRequire = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
);
const semver = updaterRequire("semver") as {
  parse: (version: string) => ProviderArgs[1]["currentVersion"];
};
const { HttpError } = updaterRequire("builder-util-runtime") as {
  HttpError: new (status: number, message: string) => Error;
};

const REPO = "/pingdotgg/t3code";
const nightly = (build: number) => `v0.1.10-nightly.20261112.${build}`;

const atomFeed = (tags: ReadonlyArray<string>) =>
  `<feed xmlns="http://www.w3.org/2005/Atom">${tags
    .map(
      (tag) =>
        `<entry><link rel="alternate" type="text/html" href="https://github.com${REPO}/releases/tag/${tag}"/><title>${tag}</title><content type="html">${tag} feed notes</content></entry>`,
    )
    .join("")}</feed>`;

/**
 * The release a nightly install on 4580 is offered when GitHub serves this feed, this `update-feed`
 * pointer, and this newest nightly from the REST API scan.
 */
const offeredRelease = async (
  feedTags: ReadonlyArray<string>,
  pointerTag: string | undefined,
  listedTag?: string | Error,
) => {
  let apiScans = 0;
  const request = async ({ path = "" }: { readonly path?: string | null }) => {
    if (path === `${REPO}/releases.atom`) return atomFeed(feedTags);
    if (path === `${REPO}/releases/download/update-feed/nightly.json`) {
      if (pointerTag === undefined) throw new Error("404");
      return JSON.stringify({ tag_name: pointerTag, name: pointerTag, body: "pointer notes" });
    }
    const manifest = /\/releases\/download\/v([^/]+)\/nightly\.yml$/.exec(path ?? "");
    if (manifest) return `version: ${manifest[1]}\npath: T3-Code.exe\nsha512: abc\n`;
    apiScans += 1;
    if (listedTag instanceof Error) throw listedTag;
    return JSON.stringify(listedTag ? [{ tag_name: listedTag, body: "API notes" }] : []);
  };
  const provider = new GitHubProvider(
    { provider: "github", owner: "pingdotgg", repo: "t3code" },
    // Only the four fields the provider reads; a real AppUpdater needs Electron.
    {
      allowPrerelease: true,
      channel: "nightly",
      currentVersion: semver.parse("0.1.10-nightly.20261112.4580"),
      fullChangelog: true,
    } as ProviderArgs[1],
    {
      isUseMultipleRangeRequest: false,
      platform: "win32",
      executor: { request },
    } as ProviderArgs[2],
  );
  const { tag, releaseNotes } = await provider.getLatestVersion();
  return { tag, releaseNotes, apiScans };
};

// What filled releases.atom on 2026-11-12: ten tags, none of them a nightly.
const crowdedFeed = Array.from({ length: 10 }, (_, i) => `v0.1.10-preview.20261112.${4550 + i}`);

describe("GitHubProvider nightly lookup", () => {
  it.each([
    ["other tags fill the feed", crowdedFeed],
    ["the feed's first nightly is an older one", [nightly(4603)]],
  ])("finds the newest nightly at the fixed pointer when %s", async (_case, feedTags) => {
    expect(await offeredRelease(feedTags, nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "pointer notes",
      apiScans: 0,
    });
  });

  it("still scans the API when the feed has no nightly and the pointer offers nothing new", async () => {
    expect(await offeredRelease(crowdedFeed, nightly(4580), nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "API notes",
      apiScans: 1,
    });
  });

  it("keeps the pointer's answer when the API scan fails", async () => {
    const rateLimited = new Error("403");
    expect(await offeredRelease(crowdedFeed, nightly(4580), rateLimited)).toMatchObject({
      tag: nightly(4580),
      apiScans: 1,
    });
  });

  it.each([
    ["the feed is newer than the pointer", nightly(4603)],
    ["there is no pointer", undefined],
    ["the pointer names another channel", "v0.1.10-preview.20261112.4700"],
  ])("keeps the feed's nightly when %s", async (_case, pointerTag) => {
    expect(await offeredRelease([nightly(4606)], pointerTag)).toEqual({
      tag: nightly(4606),
      releaseNotes: [{ version: nightly(4606).slice(1), note: `${nightly(4606)} feed notes` }],
      apiScans: 0,
    });
  });

  const windowsRelease = (build: number, names: string[], draft = false) => ({
    tag_name: nightly(build),
    draft,
    name: `Release ${build}`,
    assets: names.map((name) => ({ name })),
  });
  const withWindows = (build: number) => windowsRelease(build, ["nightly.yml", "Crew-x64.exe"]);
  const staggeredFeed = async (
    input: {
      releases?: ReturnType<typeof windowsRelease>[];
      priorManifestVersion?: string;
      latestManifest?: boolean;
      latestError?: number;
      currentBuild?: number;
    } = {},
  ) => {
    const newest = nightly(4606);
    const requested: string[] = [];
    const releaseFiles = input.releases ?? [
      windowsRelease(4606, ["nightly-linux.yml", "Crew.AppImage"]),
      windowsRelease(4605, ["nightly.yml"]),
      windowsRelease(4604, ["nightly.yml", "Crew-x64.exe"], true),
      withWindows(4603),
    ];
    const provider = new GitHubProvider(
      { provider: "github", owner: "pingdotgg", repo: "t3code" },
      {
        allowPrerelease: true,
        channel: "nightly",
        currentVersion: semver.parse(nightly(input.currentBuild ?? 4580)),
        fullChangelog: true,
      } as ProviderArgs[1],
      {
        isUseMultipleRangeRequest: false,
        platform: "win32",
        executor: {
          request: async ({ path = "" }: { path?: string | null }) => {
            if (path === null) throw new Error("Missing test request path");
            requested.push(path);
            if (path === `${REPO}/releases.atom`) return atomFeed([newest]);
            if (path.endsWith("/update-feed/nightly.json"))
              return JSON.stringify({ tag_name: newest });
            if (path.includes("/releases?")) return JSON.stringify(releaseFiles);
            const match = /\/releases\/download\/(v[^/]+)\/(nightly|latest)\.yml$/.exec(path);
            if (!match) throw new Error(`Unexpected request: ${path}`);
            const [, tag, manifest] = match;
            if (manifest === "latest" || (tag === newest && !input.latestManifest))
              throw new HttpError(
                tag === newest && manifest === "nightly" ? (input.latestError ?? 404) : 404,
                "Test manifest unavailable",
              );
            const version = tag === newest ? tag : (input.priorManifestVersion ?? tag);
            return `version: ${version!.slice(1)}\npath: Crew-x64.exe\nsha512: abc\n`;
          },
        },
      } as ProviderArgs[2],
    );
    return {
      requested,
      outcome: await provider.getLatestVersion().catch((error: unknown) => error),
    };
  };

  it("uses an older published Windows nightly when the latest tag is Linux-only", async () => {
    const { outcome, requested } = await staggeredFeed();
    expect(outcome).toMatchObject({ tag: nightly(4603), version: nightly(4603).slice(1) });
    expect(requested.filter((path) => path.includes("/releases?"))).toHaveLength(1);
    expect(requested.some((path) => path.includes(`/${nightly(4605)}/`))).toBe(false);
  });

  it("keeps the normal path when the newest tag already has Windows metadata", async () => {
    const { outcome, requested } = await staggeredFeed({ latestManifest: true });
    expect(outcome).toMatchObject({ tag: nightly(4606) });
    expect(requested.some((path) => path.includes("/releases?"))).toBe(false);
  });

  it("can report the current Windows nightly without offering a downgrade", async () => {
    const { outcome } = await staggeredFeed({ releases: [withWindows(4580)] });
    expect(outcome).toMatchObject({ tag: nightly(4580) });
  });

  it("does not switch prerelease channel, install an older version, or trust a mismatched manifest", async () => {
    const { outcome: unavailable } = await staggeredFeed({
      releases: [
        { ...withWindows(4603), tag_name: "v0.1.10-preview.20261112.4603" },
        withWindows(4570),
      ],
    });
    expect(unavailable).toMatchObject({ code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
    const { outcome: mismatched } = await staggeredFeed({ priorManifestVersion: nightly(4599) });
    expect(mismatched).toMatchObject({ code: "ERR_UPDATER_INVALID_RELEASE_FEED" });
    const { requested } = await staggeredFeed({ latestError: 403 });
    expect(requested.some((path) => path.includes("/releases?"))).toBe(false);
  });
});
