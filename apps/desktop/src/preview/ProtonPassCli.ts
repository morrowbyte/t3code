import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export type ProtonPassState = "missing" | "unsupported" | "locked" | "signed-out" | "unavailable";
export class ProtonPassUnavailable extends Schema.TaggedError<ProtonPassUnavailable>()(
  "ProtonPassUnavailable",
  {
    state: Schema.Literals(["missing", "unsupported", "locked", "signed-out", "unavailable"]),
    message: Schema.String,
  },
) {
  static new(state: ProtonPassState) {
    return new ProtonPassUnavailable({
      state,
      message:
        state === "missing" || state === "unsupported"
          ? "Proton Pass CLI is missing or unsupported. Install a stable Proton Pass CLI 2.x release from 2.4.2 onward on this desktop."
          : state === "locked" || state === "signed-out"
            ? `Proton Pass CLI is ${state}. Unlock or sign in to the CLI explicitly; the desktop app uses a separate session.`
            : "Proton Pass CLI is unavailable. Check its local installation and CLI session, then try again.",
    });
  }
}
export interface ProtonLoginReference {
  readonly shareId: string;
  readonly itemId: string;
  readonly title: string;
}
export interface ProtonPassProvider {
  vaults(signal?: AbortSignal): Promise<readonly { shareId: string; title: string }[]>;
  logins(shareId: string, signal?: AbortSignal): Promise<readonly ProtonLoginReference[]>;
  credentials(
    reference: ProtonLoginReference,
    assertCurrent?: () => void | Promise<void>,
  ): Promise<{ username: string; password: string }>;
}
export type RunProtonPass = (args: readonly string[], signal?: AbortSignal) => Promise<string>;

/** stdout is consumed privately; neither provider output nor errors enter app logs. */
export const runProtonPassEffect = (args: readonly string[]) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner
        .spawn(
          ChildProcess.make("pass-cli", [...args], {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            shell: false,
            killSignal: "SIGTERM",
            forceKillAfter: "1 second",
          }),
        )
        .pipe(Effect.mapError(() => ProtonPassUnavailable.new("missing")));
      const stdout = new Uint8Array(1024 * 1024);
      const stderr = new Uint8Array(4096);
      let stdoutBytes = 0;
      let stderrBytes = 0;
      const [, , code] = yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.runForEach((bytes) => {
              // Reject the whole excess chunk before copying or decoding any of it.
              if (bytes.byteLength > stdout.byteLength - stdoutBytes)
                return Effect.fail(ProtonPassUnavailable.new("unavailable"));
              return Effect.sync(() => {
                stdout.set(bytes, stdoutBytes);
                stdoutBytes += bytes.byteLength;
              });
            }),
          ),
          child.stderr.pipe(
            Stream.runForEach((bytes) =>
              Effect.sync(() => {
                // Keep the bounded raw prefix while continuing to drain every subsequent byte.
                const retainedBytes = Math.min(bytes.byteLength, stderr.byteLength - stderrBytes);
                stderr.set(bytes.subarray(0, retainedBytes), stderrBytes);
                stderrBytes += retainedBytes;
              }),
            ),
          ),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      // A single EOF decode handles chunk boundaries and flushes a terminal incomplete sequence.
      // ignoreBOM preserves a leading U+FEFF credential character rather than consuming it.
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      if (code !== 0) {
        const diagnostic = decoder.decode(stderr.subarray(0, stderrBytes));
        return yield* ProtonPassUnavailable.new(
          /locked|lock code|keyring/i.test(diagnostic)
            ? "locked"
            : /authenticated client|not logged|no session/i.test(diagnostic)
              ? "signed-out"
              : "unavailable",
        );
      }
      return decoder.decode(stdout.subarray(0, stdoutBytes));
    }),
  ).pipe(
    // Interrupting the scope kills the captured child, including on output overflow or timeout.
    Effect.timeout("15 seconds"),
    Effect.mapError((error) =>
      isProtonPassUnavailable(error) ? error : ProtonPassUnavailable.new("unavailable"),
    ),
  );
const cliProcessLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
);
const runProtonPass: RunProtonPass = async (args, signal) => {
  const result = await Effect.runPromise(
    runProtonPassEffect(args).pipe(Effect.result, Effect.provide(cliProcessLayer)),
    signal ? { signal } : undefined,
  );
  if (Result.isFailure(result)) throw result.failure;
  return result.success;
};
const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 4096;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const parse = (raw: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(raw);
    if (record(value)) return value;
  } catch {}
  throw ProtonPassUnavailable.new("unsupported");
};
const field = (raw: string) => (raw.endsWith("\n") ? raw.slice(0, -1) : raw);

export function makeProtonPassProvider(run: RunProtonPass = runProtonPass): ProtonPassProvider {
  const runWithSignal = (args: readonly string[], signal?: AbortSignal) =>
    signal ? run(args, signal) : run(args);
  const ready = async (signal?: AbortSignal) => {
    const banner = (await runWithSignal(["--version"], signal)).trim();
    const version = /^Proton Pass CLI (\d+\.\d+\.\d+)(?: \([^\r\n]*\))?$/.exec(banner)?.[1];
    if (!version || !satisfiesSemverRange(version, "^2.4.2"))
      throw ProtonPassUnavailable.new("unsupported");
  };
  return {
    async vaults(signal) {
      await ready(signal);
      const entries = parse(
        await runWithSignal(["vault", "list", "--output", "json"], signal),
      ).vaults;
      if (!Array.isArray(entries)) throw ProtonPassUnavailable.new("unsupported");
      return entries
        .filter(record)
        .filter((entry) => text(entry.share_id) && text(entry.name))
        .map((entry) => ({ shareId: String(entry.share_id), title: String(entry.name) }));
    },
    async logins(shareId, signal) {
      await ready(signal);
      const entries = parse(
        await runWithSignal(
          [
            "item",
            "list",
            "--share-id",
            shareId,
            "--filter-type",
            "login",
            "--filter-state",
            "active",
            "--output",
            "json",
          ],
          signal,
        ),
      ).items;
      if (!Array.isArray(entries)) throw ProtonPassUnavailable.new("unsupported");
      return entries
        .filter(record)
        .filter(
          (entry) =>
            entry.item_type === "login" &&
            entry.share_id === shareId &&
            text(entry.id) &&
            text(entry.title),
        )
        .map((entry) => ({ shareId, itemId: String(entry.id), title: String(entry.title) }));
    },
    async credentials(reference, assertCurrent = () => {}) {
      await assertCurrent();
      await ready();
      await assertCurrent();
      const read = (name: string) =>
        run([
          "item",
          "view",
          "--share-id",
          reference.shareId,
          "--item-id",
          reference.itemId,
          "--field",
          name,
        ]).then(field);
      const username = await read("username");
      await assertCurrent();
      const password = await read("password");
      await assertCurrent();
      if (!password || username.length > 65536 || password.length > 65536)
        throw ProtonPassUnavailable.new("unavailable");
      return { username, password };
    },
  };
}

const isProtonPassUnavailable = Schema.is(ProtonPassUnavailable);
