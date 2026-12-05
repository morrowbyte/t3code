import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ModelSelection } from "./modelSelection.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";
import { DeviceHostId, DeviceId } from "./device.ts";

export const BoatSize = Schema.Literals(["small", "default", "large", "xlarge"]);
export const BoatDefaults = Schema.Struct({
  ttlMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
  retentionDays: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 14 })),
});
export type BoatDefaults = typeof BoatDefaults.Type;
export const DEFAULT_BOAT_DEFAULTS: BoatDefaults = { ttlMinutes: 60, retentionDays: 14 };
export const BoatProjectConfig = Schema.Struct({
  enabled: Schema.Boolean,
  autoSetup: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  previewKind: Schema.Literals(["web", "android"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("web" as const)),
  ),
  webAccess: Schema.Literals(["hosted", "private"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("hosted" as const)),
  ),
  privateAndroidTarget: Schema.NullOr(
    Schema.Struct({ hostId: DeviceHostId, deviceId: DeviceId }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  size: BoatSize,
  ttlMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
  inheritDefaults: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  retentionDays: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 14 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(14)),
  ),
  maxConcurrent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
  budgetUsd: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 10000 })),
  snapshot: Schema.String.check(Schema.isMaxLength(200)),
  setupCommand: Schema.String.check(Schema.isMaxLength(8000)),
  devCommand: Schema.String.check(Schema.isMaxLength(8000)),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  ciEnabled: Schema.Boolean,
  ciCommand: Schema.String.check(Schema.isMaxLength(8000)),
  releaseCommand: Schema.String.check(Schema.isMaxLength(8000)),
});
export type BoatProjectConfig = typeof BoatProjectConfig.Type;

export const DEFAULT_BOAT_PROJECT: BoatProjectConfig = {
  enabled: false,
  autoSetup: false,
  previewKind: "web",
  webAccess: "hosted",
  privateAndroidTarget: null,
  size: "default",
  ttlMinutes: 60,
  inheritDefaults: true,
  retentionDays: 14,
  maxConcurrent: 2,
  budgetUsd: 20,
  snapshot: "",
  setupCommand: "",
  devCommand: "",
  port: 3000,
  ciEnabled: false,
  ciCommand: "npm test",
  releaseCommand: "",
};

export const SavedSnapshot = Schema.Struct({
  name: Schema.String,
  status: Schema.Literals(["saving", "ready", "failed"]),
});

export const BoatCommand = Schema.Struct({
  processId: Schema.Number,
  commandId: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  threadId: Schema.NullOr(ThreadId),
  expiresAt: Schema.String,
  status: Schema.Literals(["unknown", "running", "exited", "missing", "stop_requested"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("unknown" as const)),
  ),
  exitCode: Schema.NullOr(Schema.Number).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});
export type BoatCommand = typeof BoatCommand.Type;

export const BoatInstance = Schema.Struct({
  savedSnapshot: Schema.NullOr(SavedSnapshot).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  leases: Schema.Array(ThreadId).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  stoppedAt: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  requestId: Schema.String,
  projectId: ProjectId,
  sandboxId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  previewTabId: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  size: BoatSize,
  state: Schema.String,
  createdAt: Schema.String,
  expiresAt: Schema.String,
  costUsd: Schema.Number,
  snapshot: Schema.String,
  processId: Schema.NullOr(Schema.Number),
  commands: Schema.optionalKey(Schema.Array(BoatCommand)),
  deletionOperationId: Schema.NullOr(Schema.String),
  output: Schema.String,
  previewUrl: Schema.NullOr(Schema.String),
});
export type BoatInstance = typeof BoatInstance.Type;

export const BoatAnalyticsInput = Schema.Struct({
  range: Schema.Literals(["day", "week", "month"]),
  threadId: Schema.optional(ThreadId),
});
export type BoatAnalyticsInput = typeof BoatAnalyticsInput.Type;

export const BoatUsagePoint = Schema.Struct({
  since: Schema.String,
  until: Schema.String,
  seconds: Schema.NullOr(Schema.Number),
  dollars: Schema.NullOr(Schema.Number),
  measuredUntil: Schema.NullOr(Schema.String),
  recordedAt: Schema.NullOr(Schema.String),
  status: Schema.Literals(["measured", "stale", "unavailable"]),
  attribution: Schema.optional(Schema.Literals(["estimated", "unknown"])),
});
export type BoatUsagePoint = typeof BoatUsagePoint.Type;

export const BoatAnalytics = Schema.Struct({
  range: BoatAnalyticsInput.fields.range,
  since: Schema.String,
  until: Schema.String,
  generatedAt: Schema.String,
  omittedInstances: Schema.Number,
  activeInstances: Schema.Struct({
    small: Schema.Number,
    default: Schema.Number,
    large: Schema.Number,
    xlarge: Schema.Number,
  }),
  instances: Schema.Array(
    Schema.Struct({
      requestId: Schema.String,
      projectId: ProjectId,
      sandboxId: Schema.NullOr(Schema.String),
      size: BoatSize,
      state: Schema.String,
      threadIds: Schema.Array(ThreadId),
      historyKnownSince: Schema.NullOr(Schema.String),
      points: Schema.Array(BoatUsagePoint),
      threadPoints: Schema.Array(BoatUsagePoint),
      starts: Schema.Number,
      stops: Schema.Number,
    }),
  ),
});
export type BoatAnalytics = typeof BoatAnalytics.Type;

export const BoatState = Schema.Struct({
  defaults: BoatDefaults,
  configured: Schema.Boolean,
  account: Schema.NullOr(
    Schema.Struct({
      status: Schema.String,
      canStart: Schema.Boolean,
      reason: Schema.NullOr(Schema.String),
      remainingHours: Schema.Number,
      walletUsd: Schema.Number,
      maxConcurrent: Schema.Number,
      sizes: Schema.Array(BoatSize),
    }),
  ),
  projects: Schema.Record(ProjectId, BoatProjectConfig),
  instances: Schema.Array(BoatInstance),
  commandResult: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["unknown", "running", "exited", "missing", "timed_out"]),
      processId: Schema.NullOr(Schema.Number),
      commandId: Schema.NullOr(Schema.String),
      exitCode: Schema.NullOr(Schema.Number),
      output: Schema.String,
    }),
  ),
  analytics: Schema.optional(BoatAnalytics),
});
export type BoatState = typeof BoatState.Type;

export const BoatReadInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  analytics: Schema.optional(BoatAnalyticsInput),
});
export const BoatConnectInput = Schema.Struct({ apiKey: Schema.Redacted(Schema.String) });
export const BoatProjectInput = Schema.Struct({ projectId: ProjectId, config: BoatProjectConfig });
const instanceFields = {
  projectId: ProjectId,
  threadId: Schema.optional(ThreadId),
  requestId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
};
export const BoatAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("exec"),
    ...instanceFields,
    command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
    backgroundSeconds: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86400 })),
    ),
  }),
  Schema.Struct({
    action: Schema.Literals(["start", "resume", "renew"]),
    ...instanceFields,
    ttlMinutes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))),
  }),
  Schema.Struct({
    action: Schema.Literals(["stop", "delete", "preview", "prepare", "snapshot"]),
    ...instanceFields,
  }),
  Schema.Struct({
    action: Schema.Literals(["logs", "cancel"]),
    ...instanceFields,
    processId: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0))),
  }),
]);
export type BoatAction = typeof BoatAction.Type;

const BoatTransferFile = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export const BoatTransferProposal = Schema.Struct({
  projectId: ProjectId,
  requestId: instanceFields.requestId,
  sandboxId: Schema.String.check(Schema.isMinLength(1)),
  expected: Schema.Struct({
    revision: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    ownerThreadId: ThreadId,
    source: Schema.NullOr(
      Schema.Struct({
        projectId: ProjectId,
        threadId: Schema.NullOr(ThreadId),
        workspaceRoot: Schema.String,
        sourceTree: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  target: Schema.Struct({
    threadId: ThreadId,
    workspaceRoot: Schema.String,
    head: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40,64}$/)),
    files: Schema.Array(BoatTransferFile).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  }),
});
export type BoatTransferProposal = typeof BoatTransferProposal.Type;
export const BoatTransferInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("inspect"),
    projectId: ProjectId,
    requestId: instanceFields.requestId,
    sandboxId: Schema.String.check(Schema.isMinLength(1)),
    targetThreadId: ThreadId,
    receiptPaths: Schema.Array(BoatTransferFile.fields.path).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(64),
    ),
  }),
  Schema.Struct({ action: Schema.Literal("commit"), proposal: BoatTransferProposal }),
]);
export type BoatTransferInput = typeof BoatTransferInput.Type;
export const BoatTransferReceipt = Schema.Struct({
  proposal: BoatTransferProposal,
  committed: Schema.Boolean,
});
export type BoatTransferReceipt = typeof BoatTransferReceipt.Type;

export class BoatError extends Schema.TaggedError<BoatError>()("BoatError", {
  category: Schema.Literals([
    "not_configured",
    "disabled",
    "budget",
    "capacity",
    "not_found",
    "provider",
    "storage",
    "invalid_key",
    "conflict",
  ]),
  status: Schema.optional(Schema.Number),
}) {
  override get message() {
    switch (this.category) {
      case "not_configured":
        return "Connect a Boat account in Settings first.";
      case "disabled":
        return "Enable Boat for this project first.";
      case "budget":
        return "This project's Boat budget is exhausted.";
      case "capacity":
        return "The account or project has no available Boat capacity.";
      case "not_found":
        return "This Boat environment was not found in the project.";
      case "invalid_key":
        return "Boat did not accept this API key.";
      case "conflict":
        return "Reconcile the pending Boat operation before starting another.";
      case "storage":
        return "The Boat state could not be saved or read.";
      case "provider":
        return `Boat could not complete the request${this.status ? ` (HTTP ${this.status})` : ""}.`;
    }
  }
}

export const BoatSetupInput = Schema.Struct({
  projectId: ProjectId,
  modelSelection: Schema.optional(ModelSelection),
});
export type BoatSetupInput = typeof BoatSetupInput.Type;
export const BoatSetupResult = Schema.Struct({ threadId: ThreadId, resumed: Schema.Boolean });
export type BoatSetupResult = typeof BoatSetupResult.Type;
export class BoatSetupError extends Schema.TaggedError<BoatSetupError>()("BoatSetupError", {
  projectId: ProjectId,
  threadId: ThreadId,
  stage: Schema.Literals(["project", "clone", "boat", "provider", "launch"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    switch (this.stage) {
      case "project":
        return "The project is unavailable. Reconnect and reopen the project to resume setup.";
      case "clone":
        return "The repository was not cloned. Retry the clone, then resume Boat setup for this project.";
      case "boat":
        return "Boat is unavailable. Check the Boat account and enable Boat for this project, then resume setup.";
      case "provider":
        return "No setup provider is available. Choose an enabled default provider and model in Settings, then resume setup.";
      case "launch":
        return "The setup agent could not start. Reopen the project's setup thread to continue; retrying setup uses the same thread.";
    }
  }
}
