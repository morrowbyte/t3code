import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { providerMessageText } from "@t3tools/provider-core/server/messageProvenance";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  isProviderNativeSubagentThread,
  MessageId,
  NodeId,
  type ModelSelection,
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpExternalTaskEventsResult,
  OrchestratorMcpTaskCancelResult,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadReadResult,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  type ScheduledTask,
  RuntimeRequestId,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { McpSchema, McpServer } from "effect/ai";

import { CodexOrchestratorReplayHarness } from "../orchestration-v2/Adapters/CodexAdapterV2.testkit.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import {
  decodeProviderReplayNdjson,
  materializeReplayTranscriptWorkspace,
} from "@t3tools/provider-testing/replayTranscript";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { type OrchestrationV2ProviderCapabilities } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import { type OrchestrationV2ProviderSession } from "@t3tools/contracts";
import { type OrchestrationV2ProviderThread } from "@t3tools/contracts";
import { TurnItemId } from "@t3tools/contracts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as Fiber from "effect/Fiber";
import { EventId } from "@t3tools/contracts";
import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { IsoDateTime } from "@t3tools/contracts";
import { type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { OrchestratorMcpThreadWaitResult } from "@t3tools/contracts";

import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { type JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
import { threadShellFromProjection } from "../orchestration-v2/ProjectionStore.ts";
import { delegatedTaskRun } from "./OrchestratorMcpService.ts";
import { hasPendingChildRuns } from "./OrchestratorMcpService.ts";
import { isLiveCallerShell } from "./threadAccess.ts";
import { OrchestratorMcpCreateThreadsResult } from "@t3tools/contracts";
import { ThreadMetadataMcpUpdateResult } from "@t3tools/contracts";
import { OrchestratorMcpThreadListResult } from "@t3tools/contracts";
import { type OrchestrationV2DelegatedCompletionDelivery } from "@t3tools/contracts";
interface CapturedTurn {
  readonly instanceId: ProviderInstanceId;
  readonly threadId: ThreadId;
  readonly text: string;
}

function unsupported(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

function makeDeterministicAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly shouldComplete: (turn: ProviderAdapter.ProviderAdapterV2TurnInput) => boolean;
  readonly terminalGate?: (
    turn: ProviderAdapter.ProviderAdapterV2TurnInput,
  ) => Deferred.Deferred<void> | undefined;
  readonly response: (turn: ProviderAdapter.ProviderAdapterV2TurnInput) => string;
  readonly steerReceived?: (
    steer: ProviderAdapter.ProviderAdapterV2SteerInput,
  ) => Deferred.Deferred<void> | undefined;
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: sessionInput.modelSelection.model,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const publish = (providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
          Effect.forEach(providerEvents, (event) => PubSub.publish(events, event), {
            discard: true,
          });
        const runOrdinals = new Map<ProviderTurnId, number>();
        const turnInputs = new Map<ProviderTurnId, ProviderAdapter.ProviderAdapterV2TurnInput>();

        return {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          events: Stream.fromPubSub(events),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              const createdAt = yield* DateTime.now;
              const nativeThreadId = `${input.driver}:${threadInput.threadId}`;
              return {
                id: ProviderThreadId.make(`provider-thread:${nativeThreadId}`),
                driver: input.driver,
                providerInstanceId: input.instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver: input.driver,
                  nativeId: nativeThreadId,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              yield* Ref.update(input.capturedTurns, (turns) => [
                ...turns,
                {
                  instanceId: input.instanceId,
                  threadId: turnInput.threadId,
                  text: turnInput.message.text,
                },
              ]);
              const eventTime = yield* DateTime.now;
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.instanceId}:${turnInput.threadId}:${turnInput.attemptId}:${turnInput.providerTurnOrdinal}`,
              );
              runOrdinals.set(providerTurnId, turnInput.runOrdinal);
              turnInputs.set(providerTurnId, turnInput);
              yield* publish([
                {
                  type: "provider_turn.updated",
                  driver: input.driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turnInput.providerThread.id,
                    nodeId: turnInput.rootNodeId,
                    runAttemptId: turnInput.attemptId,
                    nativeTurnRef: {
                      driver: input.driver,
                      nativeId: `native-turn:${turnInput.threadId}:${turnInput.attemptId}:${turnInput.providerTurnOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turnInput.providerTurnOrdinal,
                    status: "running",
                    startedAt: eventTime,
                    completedAt: null,
                  },
                },
              ]);
              const terminalGate = input.terminalGate?.(turnInput);
              if (terminalGate !== undefined) {
                yield* Deferred.await(terminalGate);
              } else if (!input.shouldComplete(turnInput)) {
                return;
              }
              const response = input.response(turnInput);
              yield* publish([
                {
                  type: "provider_turn.updated",
                  driver: input.driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turnInput.providerThread.id,
                    nodeId: turnInput.rootNodeId,
                    runAttemptId: turnInput.attemptId,
                    nativeTurnRef: {
                      driver: input.driver,
                      nativeId: `native-turn:${turnInput.threadId}:${turnInput.attemptId}:${turnInput.providerTurnOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turnInput.providerTurnOrdinal,
                    status: "completed",
                    startedAt: eventTime,
                    completedAt: eventTime,
                  },
                },
                {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(
                      `turn-item:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: "completed",
                    title: null,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    updatedAt: eventTime,
                    type: "assistant_message",
                    messageId: MessageId.make(
                      `message:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    text: response,
                    streaming: false,
                  },
                },
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: turnInput.providerThread.id,
                  providerTurnId,
                  runOrdinal: turnInput.runOrdinal,
                  status: "completed",
                  failure: null,
                  threadDisposition: "reusable",
                },
              ]);
            }),
          steerTurn: (steer) => {
            const received = input.steerReceived?.(steer);
            return received === undefined
              ? Effect.void
              : Deferred.succeed(received, undefined).pipe(Effect.asVoid);
          },
          interruptTurn: ({ providerThread, providerTurnId }) =>
            Effect.gen(function* () {
              const turnInput = turnInputs.get(providerTurnId);
              const completedAt = yield* DateTime.now;
              if (turnInput !== undefined) {
                yield* publish([
                  {
                    type: "provider_turn.updated",
                    driver: input.driver,
                    providerTurn: {
                      id: providerTurnId,
                      providerThreadId: providerThread.id,
                      nodeId: turnInput.rootNodeId,
                      runAttemptId: turnInput.attemptId,
                      nativeTurnRef: {
                        driver: input.driver,
                        nativeId: `native-turn:${turnInput.threadId}:${turnInput.attemptId}:${turnInput.providerTurnOrdinal}`,
                        strength: "strong",
                      },
                      ordinal: turnInput.providerTurnOrdinal,
                      status: "interrupted",
                      startedAt: completedAt,
                      completedAt,
                    },
                  },
                ]);
              }
              yield* publish([
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: providerThread.id,
                  providerTurnId,
                  runOrdinal: runOrdinals.get(providerTurnId) ?? 1,
                  status: "interrupted",
                  failure: null,
                  threadDisposition: "reusable",
                },
              ]);
            }),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () =>
            unsupported(input.driver, "readThreadSnapshot is unused in this test"),
          rollbackThread: () => unsupported(input.driver, "rollbackThread is unused in this test"),
          forkThread: () => unsupported(input.driver, "forkThread is unused in this test"),
        };
      }),
  };
}

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const claudeInstanceId = ProviderInstanceId.make("claudeAgent");

const claudeModel = "claude-sonnet-4-6";

function scheduledTaskFromUpsert(input: ScheduledTaskUpsertInput): ScheduledTask {
  const timestamp = IsoDateTime.make("2026-07-01T09:00:00.000Z");
  return {
    id: input.id ?? ScheduledTaskId.make(`scheduled-task:${input.commandId ?? "stub"}`),
    title: input.title,
    prompt: input.prompt,
    enabled: input.enabled,
    schedule:
      input.schedule.type === "webhook"
        ? {
            type: "webhook",
            signature:
              input.schedule.signature == null
                ? null
                : {
                    header: input.schedule.signature.header,
                    encoding: input.schedule.signature.encoding,
                    prefix: input.schedule.signature.prefix,
                  },
          }
        : input.schedule,
    projectId: input.projectId,
    threadId: input.threadId ?? null,
    workspaceStrategy: input.workspaceStrategy,
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    createdBy: input.createdBy ?? "user",
    creationSource: input.creationSource ?? "web",
    createdAt: timestamp,
    updatedAt: timestamp,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

function waitForProjection(
  orchestrator: Orchestrator.OrchestratorV2Shape,
  threadId: ThreadId,
  predicate: (projection: OrchestrationV2ThreadProjection) => boolean,
) {
  return Effect.gen(function* () {
    const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
    return yield* Stream.concat(
      Stream.fromEffect(orchestrator.getThreadProjection(threadId)),
      orchestrator
        .streamStoredEventsFrom({ threadId, afterSequence })
        .pipe(Stream.mapEffect(() => orchestrator.getThreadProjection(threadId))),
    ).pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));
  });
}

const claudeSelection = {
  instanceId: claudeInstanceId,
  model: claudeModel,
} satisfies ModelSelection;

const decodeThreadWaitResult = Schema.decodeUnknownEffect(OrchestratorMcpThreadWaitResult);

const decodeThreadReadResult = Schema.decodeUnknownEffect(OrchestratorMcpThreadReadResult);

const decodeTaskCancelResult = Schema.decodeUnknownEffect(OrchestratorMcpTaskCancelResult);

const createdThreadPrompt = "Complete the newly created ordinary thread.";

const decodeCreateThreadsResult = Schema.decodeUnknownEffect(OrchestratorMcpCreateThreadsResult);

const decodeThreadUpdateResult = Schema.decodeUnknownEffect(ThreadMetadataMcpUpdateResult);

const decodeThreadListResult = Schema.decodeUnknownEffect(OrchestratorMcpThreadListResult);

const layerLocalToolkit = McpHttpServer.layerOrchestratorToolkit.pipe(
  Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
  Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
  Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
  Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
);
const layerOrchestratorToolkit = layerLocalToolkit.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

/** A task delegated here always has a local child thread. */
const localChild = (childThreadId: ThreadId | null): ThreadId => {
  if (childThreadId === null) throw new Error("expected a local delegated child");
  return childThreadId;
};

// Effect returns a declared tool failure as `isError` with its encoded payload
// as JSON text, never as `structuredContent`.

const parentThreadId = ThreadId.make("thread:mcp-orchestrator-parent");
const projectId = ProjectId.make("project:mcp-orchestrator");
const layerFixtureProject = (cwd: string, projectIds: ReadonlyArray<ProjectId> = [projectId]) =>
  Layer.mock(ProjectService.ProjectService)({
    getById: (id) =>
      Effect.succeed(
        projectIds.includes(id)
          ? Option.some({ id, workspaceRoot: cwd, defaultModelSelection: null } as never)
          : Option.none(),
      ),
  });

const codexInstanceId = ProviderInstanceId.make("codex");
const codexModel = "gpt-5.4";
const parentPrompt = "Keep this parent turn active while orchestration tools are tested.";
const delegatedPrompt = "Inspect the delegated API boundary and return the result.";
const delegatedResult = "Delegated API boundary inspected.";
const cancellationPrompt = "Remain active until the parent cancels this delegated task.";
const queuedFollowupPrompt = "Complete the queued follow-up and return the final result.";
const queuedFollowupResult = "Queued delegated follow-up completed.";
const partialFollowupResult =
  "Fieldnotes draft and publish logic passed simulated DOM checks. The local HTTP socket was blocked, so the real browser keyboard, cross-tab behavior, and 390px mobile layout still need verification.";
const decodeThreadRead = Schema.decodeUnknownEffect(OrchestratorMcpThreadReadResult);
const longFollowupResult = "Long delegated follow-up line. ".repeat(1_500);

const providerPrompt = (text: string) =>
  text.startsWith("[T3 agent message:") ? text.slice(text.indexOf("\n\n") + 2) : text;

const delegatedProviderPrompt = (text: string) =>
  providerMessageText(
    { createdBy: "agent", creationSource: "mcp", senderThreadId: parentThreadId },
    text,
  );

const decodeDelegateTask = Schema.decodeUnknownEffect(OrchestratorMcpDelegateTaskResult);
const decodeDelegateTaskResult = (input: unknown) =>
  decodeDelegateTask(input).pipe(
    Effect.map((task) => ({ ...task, childThreadId: localChild(task.childThreadId) })),
  );
const decodeThreadInterruptResult = Schema.decodeUnknownEffect(
  OrchestratorMcpThreadInterruptResult,
);
const decodeThreadSendResult = Schema.decodeUnknownEffect(OrchestratorMcpThreadSendResult);

const codexSelection = {
  instanceId: codexInstanceId,
  model: codexModel,
} satisfies ModelSelection;

const delegatedTaskStatusTranscriptFile = new URL(
  "../orchestration-v2/testkit/fixtures/delegated_task_status/codex_transcript.ndjson",
  import.meta.url,
);

const readDelegatedTaskStatusTranscript = Effect.fn("readDelegatedTaskStatusTranscript")(
  function* (followupResult: string) {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(NodeURL.fileURLToPath(delegatedTaskStatusTranscriptFile));
    const transcript = yield* decodeProviderReplayNdjson(
      text
        .replaceAll(queuedFollowupResult, followupResult)
        .replaceAll(
          JSON.stringify(delegatedPrompt),
          JSON.stringify(delegatedProviderPrompt(delegatedPrompt)),
        )
        .replaceAll(
          JSON.stringify(cancellationPrompt),
          JSON.stringify(delegatedProviderPrompt(cancellationPrompt)),
        )
        .replaceAll(
          JSON.stringify(queuedFollowupPrompt),
          JSON.stringify(delegatedProviderPrompt(queuedFollowupPrompt)),
        ),
    );
    // The recording ends when the recorder closes the app-server while the parent
    // turn is still open. This test keeps acting as that parent afterwards, and
    // replaying the exit would kill the shared process and fail the parent run.
    return {
      ...transcript,
      entries: transcript.entries.filter((entry) => entry.type !== "runtime_exit"),
    };
  },
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

function makeProviderSnapshot(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly optionDescriptors?: ReadonlyArray<ProviderOptionDescriptor>;
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-06-17T00:00:00.000Z",
    models: [
      {
        slug: input.model,
        name: input.model,
        isCustom: false,
        capabilities:
          input.optionDescriptors === undefined
            ? null
            : { optionDescriptors: input.optionDescriptors },
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "orchestrator-mcp-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "orchestrator-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const layerMemorySecretStore = Layer.sync(ServerSecretStore.ServerSecretStore, () => {
  const stored = new Map<string, Uint8Array>();
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.succeed(Option.fromNullishOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    create: (name, value) => Effect.sync(() => void stored.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = stored.get(name);
        if (existing) return existing;
        const value = new Uint8Array(bytes).fill(7);
        stored.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
});

const layerUnusedScheduledTaskStub = Layer.succeed(
  ScheduledTaskService.ScheduledTaskService,
  ScheduledTaskService.ScheduledTaskService.of({
    list: () => Effect.succeed({ tasks: [] }),
    subscribeList: () => Stream.succeed({ tasks: [] }),
    upsert: () => Effect.die("ScheduledTaskService.upsert is unused in this test"),
    setEnabled: () => Effect.die("ScheduledTaskService.setEnabled is unused in this test"),
    delete: () => Effect.die("ScheduledTaskService.delete is unused in this test"),
    deleteForThread: () => Effect.die("unused in this test"),
    moveThreadTasks: () => Effect.die("unused in this test"),
    runNow: () => Effect.die("ScheduledTaskService.runNow is unused in this test"),
    rotateWebhookToken: () => Effect.die("unused in this test"),
    listWebhookDeliveries: () => Effect.die("unused in this test"),
    getWebhookDelivery: () => Effect.die("unused in this test"),
    triggerWebhook: () => Effect.die("unused in this test"),
  }),
);

const decodeOrchestratorMcpExternalTaskEventsResult = Schema.decodeUnknownEffect(
  OrchestratorMcpExternalTaskEventsResult,
);

describe("orchestrator MCP toolkit", () => {
  it.live(
    "admits three explicit text-tool tasks and starts their children alongside an active provider run",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("conversation-work-admission");
          const destinationId = ProjectId.make("project:conversation-work-destination");
          const baseChecks: Array<ProjectId> = [];
          const preparationCalls: Array<{
            commandId: CommandId;
            threadId: ThreadId;
            runId: RunId;
          }> = [];
          let losePreparationResponse = true;
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const registry = ProviderAdapterRegistry.layerFromAdapters([
            makeDeterministicAdapter({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              capabilities: CodexProviderCapabilitiesV2,
              capturedTurns,
              shouldComplete: () => false,
              response: () => "No result has completed.",
            }),
          ]);
          const layerProjects = Layer.mock(ProjectService.ProjectService)({
            getById: (id) =>
              Effect.succeed(
                id === projectId || id === destinationId
                  ? Option.some({
                      id,
                      workspaceRoot: id === destinationId ? `${cwd}/destination` : cwd,
                      defaultModelSelection: null,
                    } as never)
                  : Option.none(),
              ),
          });
          const runtime = ProviderReplayHarness.layerWithRegistry(
            {
              name: "conversation-work-admission",
              runtimePolicyOverride: { cwd, approvalPolicy: "never" },
            },
            registry,
            { projectServiceLayer: layerProjects },
          );
          const domain = Layer.mergeAll(
            runtime,
            ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
            ThreadManagementService.layer.pipe(
              Layer.provide(runtime),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              ),
            ),
          );
          const layer = layerLocalToolkit.pipe(
            Layer.provide(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                checkWorktreeBase: ({ projectId: checkedProjectId, workspaceStrategy }) =>
                  Effect.suspend(() => {
                    baseChecks.push(checkedProjectId);
                    return workspaceStrategy.type === "worktree" &&
                      workspaceStrategy.baseRef === "missing-base"
                      ? Effect.fail(
                          new ThreadLaunchService.ThreadLaunchBaseRefError({
                            projectId: checkedProjectId,
                            projectTitle: "Destination",
                            workspaceRoot: `${cwd}/destination`,
                            baseRef: workspaceStrategy.baseRef,
                          }),
                        )
                      : Effect.void;
                  }),
                prepareRun: (input) =>
                  Effect.suspend(() => {
                    preparationCalls.push(input);
                    if (losePreparationResponse) {
                      losePreparationResponse = false;
                      return Effect.die("Lost response after durable child admission");
                    }
                    return Effect.void;
                  }),
              }),
            ),
            Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provideMerge(domain),
            Layer.provide(registry),
            Layer.provide(
              ProviderRegistryMock.layer([
                {
                  ...makeProviderSnapshot({
                    instanceId: codexInstanceId,
                    driver: ProviderDriverKind.make("codex"),
                    model: codexModel,
                  }),
                  supportedRuntimeModes: ["approval-required", "auto", "full-access"],
                },
              ]),
            ),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(layerUnusedScheduledTaskStub),
            Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
            Layer.provide(layerProjects),
            Layer.provideMerge(
              SecretRequests.layer.pipe(
                Layer.provide(layerMemorySecretStore),
                Layer.provide(domain),
              ),
            ),
            Layer.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layer,
                Layer.succeed(SecretResolver.SecretResolver, {
                  read: (references) => Effect.succeed(references.map(() => undefined)),
                  invalidate: () => Effect.void,
                  label: (provider) => Effect.succeed(provider),
                }),
              ),
            ),
          );
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const threads = yield* ThreadManagementService.ThreadManagementService;
            const server = yield* McpServer.McpServer;
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("conversation-work:create"),
              threadId: parentThreadId,
              projectId,
              title: "Ongoing conversation",
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
              createdBy: "user",
              creationSource: "web",
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("conversation-work:expert"),
              threadId: parentThreadId,
              messageId: MessageId.make("conversation-work:expert"),
              text: "Keep the expert task active",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const waitRunning = (threadId: ThreadId, runId: RunId) =>
              threads
                .streamStoredEventsFrom({
                  threadId,
                  afterSequence: 0,
                  eventType: "provider-turn.updated",
                })
                .pipe(
                  Stream.filter(
                    ({ event }) =>
                      event.type === "provider-turn.updated" &&
                      event.runId === runId &&
                      event.payload.status === "running",
                  ),
                  Stream.runHead,
                );
            const original = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
            yield* waitRunning(parentThreadId, original.id);
            const scope: McpInvocationContext.McpInvocationScope = {
              environmentId: EnvironmentId.make("conversation-work-test"),
              requestNamespace: "conversation-work-test",
              capabilities: new Set(["orchestration"]),
              issuedAt: 1,
              client: undefined,
              thread: {
                threadId: parentThreadId,
                providerSessionId: "mcp-provider-session-parent",
                providerInstanceId: codexInstanceId,
              },
            };
            const invoke = (args: Record<string, unknown>, invocation = scope) =>
              server
                .callTool({ name: "t3_thread_send", arguments: args })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
                  Effect.provideService(McpSchema.McpServerClient, client),
                );
            for (const invalid of [
              { threadId: "missing-thread", delegation: {} },
              { threadId: parentThreadId, delegation: { projectId: "missing-project" } },
              {
                threadId: parentThreadId,
                delegation: {
                  target: { providerInstanceId: "missing-provider", model: "unknown" },
                },
              },
              { threadId: parentThreadId, delegation: {}, mode: "steer" },
            ])
              expect(
                (yield* invoke({
                  message: "Must be refused",
                  clientRequestId: `invalid-${JSON.stringify(invalid)}`,
                  ...invalid,
                })).isError,
              ).toBe(true);
            expect(
              (yield* invoke(
                {
                  threadId: parentThreadId,
                  message: "Unauthorized",
                  clientRequestId: "unauthorized",
                  delegation: {},
                },
                { ...scope, capabilities: new Set() },
              )).isError,
            ).toBe(true);
            const admitted: Array<OrchestratorMcpThreadSendResult> = [];
            for (const [index, message] of [
              "Research releases",
              "Inspect another issue",
              "Check the requested posts",
            ].entries()) {
              const request = {
                threadId: parentThreadId,
                message,
                clientRequestId: `independent-${index}`,
                delegation: {},
              };
              const response = yield* invoke(request);
              expect(response.isError).not.toBe(true);
              const result = yield* decodeThreadSendResult(response.structuredContent);
              expect(result.delivery).toBe("delegated");
              expect(result.admissionStatus).toBe("completed");
              expect(result.childThreadId).toBeDefined();
              expect(result.childRunId).toBeDefined();
              const replay = yield* decodeThreadSendResult(
                (yield* invoke(request)).structuredContent,
              );
              const { status: initialStatus, ...admission } = result;
              const { status: replayStatus, ...replayedAdmission } = replay;
              expect(["starting", "running"]).toContain(initialStatus);
              expect(["starting", "running"]).toContain(replayStatus);
              expect(replayedAdmission).toEqual(admission);
              expect(
                (yield* invoke({ ...request, message: "Changed request under the same identity" }))
                  .isError,
              ).toBe(true);
              admitted.push(result);
            }
            for (const task of admitted) {
              yield* waitRunning(task.childThreadId!, task.childRunId!);
              const child = yield* orchestrator.getThreadProjection(task.childThreadId!);
              expect(child.runs[0]!.status).toBe("running");
              expect(child.messages).toHaveLength(1);
              const status = yield* server
                .callTool({ name: "task_status", arguments: { taskId: task.taskId } })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
                  Effect.provideService(McpSchema.McpServerClient, client),
                );
              expect(status.isError).not.toBe(true);
              expect(status.structuredContent).toMatchObject({
                taskId: task.taskId,
                childThreadId: task.childThreadId,
                workState: "working",
              });
            }
            const parent = yield* orchestrator.getThreadProjection(parentThreadId);
            expect(parent.subagents).toHaveLength(3);
            expect(parent.runs.find((run) => run.id === original.id)!.status).toBe("running");
            expect(parent.runs.filter((run) => run.status === "queued")).toHaveLength(0);
            expect(yield* Ref.get(capturedTurns)).toHaveLength(4);
            const projects = yield* ProjectStore.ProjectStoreV2;
            yield* projects.apply({
              sequence: 1,
              eventId: EventId.make("create-prepared-destination"),
              aggregateKind: "project",
              aggregateId: destinationId,
              occurredAt: "2026-10-23T18:00:00Z",
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId: destinationId,
                title: "Destination",
                workspaceRoot: `${cwd}/destination`,
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-10-23T18:00:00Z",
                updatedAt: "2026-10-23T18:00:00Z",
              },
            });

            const preparedRequest = {
              threadId: parentThreadId,
              message: "Implement in the destination worktree",
              clientRequestId: "prepared-destination",
              delegation: {
                projectId: destinationId,
                target: { providerInstanceId: codexInstanceId, model: codexModel, options: {} },
                workspaceStrategy: {
                  type: "worktree",
                  baseRef: "main",
                  branch: "feature/task",
                  startFromOrigin: false,
                },
              },
            };
            for (const [index, delegation] of [
              { ...preparedRequest.delegation, target: {} },
              { ...preparedRequest.delegation, target: { providerInstanceId: codexInstanceId } },
              {
                ...preparedRequest.delegation,
                target: { ...preparedRequest.delegation.target, projectId: destinationId },
              },
              {
                ...preparedRequest.delegation,
                target: {
                  ...preparedRequest.delegation.target,
                  environmentId: scope.environmentId,
                },
              },
              { ...preparedRequest.delegation, workspaceStrategy: { type: "root" } },
              {
                ...preparedRequest.delegation,
                workspaceStrategy: { type: "existing_worktree", worktreePath: cwd },
              },
            ].entries()) {
              const denied = yield* invoke({
                ...preparedRequest,
                delegation,
                clientRequestId: `invalid-prepared-${index}`,
              }).pipe(Effect.exit);
              expect(Exit.isFailure(denied) || denied.value.isError === true).toBe(true);
            }
            expect(
              (yield* invoke({
                ...preparedRequest,
                clientRequestId: "missing-destination-base",
                delegation: {
                  ...preparedRequest.delegation,
                  workspaceStrategy: {
                    ...preparedRequest.delegation.workspaceStrategy,
                    baseRef: "missing-base",
                  },
                },
              })).isError,
            ).toBe(true);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
            ).toHaveLength(3);
            expect(
              (yield* invoke(
                { ...preparedRequest, clientRequestId: "remote-prepared" },
                {
                  ...scope,
                  remoteSender: {
                    environmentId: EnvironmentId.make("another-environment"),
                    threadId: parentThreadId,
                  },
                },
              )).isError,
            ).toBe(true);
            const lost = yield* invoke(preparedRequest);
            expect(lost.isError).toBe(true);
            const accepted = yield* orchestrator.getThreadProjection(parentThreadId);
            const preparedTask = accepted.subagents.find(
              (task) => !admitted.some((prior) => prior.taskId === task.id),
            )!;
            const child = yield* orchestrator.getThreadProjection(preparedTask.childThreadId!);
            expect(child.thread).toMatchObject({
              projectId: destinationId,
              lineage: { parentThreadId, relationshipToParent: "subagent" },
            });
            expect(child.runs[0]).toMatchObject({
              status: "preparing",
              workspacePreparation: preparedRequest.delegation.workspaceStrategy,
            });
            expect(child.thread.modelSelection).toEqual({ ...codexSelection, options: [] });
            const recovered = yield* invoke({
              ...preparedRequest,
              environmentId: scope.environmentId,
            });
            expect(recovered.isError).not.toBe(true);
            expect(recovered.structuredContent).toMatchObject({
              childThreadId: child.thread.id,
              childRunId: child.runs[0]!.id,
              taskId: preparedTask.id,
              admissionStatus: "completed",
              status: "preparing",
            });
            expect(baseChecks).toEqual([destinationId, destinationId]);
            expect(preparationCalls).toHaveLength(2);
            expect(preparationCalls[1]).toEqual(preparationCalls[0]);
            for (const delegation of [
              { ...preparedRequest.delegation, projectId },
              {
                ...preparedRequest.delegation,
                workspaceStrategy: {
                  ...preparedRequest.delegation.workspaceStrategy,
                  baseRef: "other",
                },
              },
              {
                ...preparedRequest.delegation,
                workspaceStrategy: {
                  ...preparedRequest.delegation.workspaceStrategy,
                  branch: "feature/other",
                },
              },
              {
                ...preparedRequest.delegation,
                target: { ...preparedRequest.delegation.target, model: "other" },
              },
              {
                ...preparedRequest.delegation,
                target: {
                  ...preparedRequest.delegation.target,
                  options: { reasoningEffort: "high" },
                },
              },
            ]) {
              expect((yield* invoke({ ...preparedRequest, delegation })).isError).toBe(true);
            }
            expect(
              (yield* Ref.get(capturedTurns)).some((turn) => turn.threadId === child.thread.id),
            ).toBe(false);
            const unchangedParent = yield* orchestrator.getThreadProjection(parentThreadId);
            expect(unchangedParent.thread).toMatchObject({ projectId, worktreePath: cwd });
            expect(unchangedParent.runs.find((run) => run.id === original.id)!.status).toBe(
              "running",
            );
            yield* orchestrator.dispatch({
              type: "thread.interaction-mode.set",
              commandId: CommandId.make("change-conversation-default"),
              threadId: parentThreadId,
              interactionMode: "plan",
            });
            const retry = yield* invoke({
              threadId: parentThreadId,
              message: "Research releases",
              clientRequestId: "independent-0",
              delegation: {},
            });
            expect(retry.isError).not.toBe(true);
            expect(retry.structuredContent).toMatchObject({
              taskId: admitted[0]!.taskId,
              childThreadId: admitted[0]!.childThreadId,
              childRunId: admitted[0]!.childRunId,
            });
            yield* orchestrator.dispatch({
              type: "thread.runtime-mode.set",
              commandId: CommandId.make("change-conversation-runtime-default"),
              threadId: parentThreadId,
              runtimeMode: "auto-accept-edits",
            });
            const inherited = yield* invoke({
              threadId: parentThreadId,
              message: "Reject unsupported inheritance before choosing an explicit supported mode",
              clientRequestId: "supported-inheritance",
              delegation: {},
            });
            expect(inherited.isError).toBe(true);
            const explicitlyNarrowed = yield* invoke({
              threadId: parentThreadId,
              message: "Use the explicitly chosen supported mode",
              clientRequestId: "explicit-supported-mode",
              delegation: { runtimeMode: "approval-required" },
            });
            expect(explicitlyNarrowed.isError).not.toBe(true);
            const inheritedReceipt = yield* decodeThreadSendResult(
              explicitlyNarrowed.structuredContent,
            );
            expect(
              (yield* orchestrator.getThreadProjection(inheritedReceipt.childThreadId!)).thread
                .runtimeMode,
            ).toBe("approval-required");
            yield* orchestrator.dispatch({
              type: "thread.stop",
              commandId: CommandId.make("stop-conversation-before-late-tool"),
              threadId: parentThreadId,
              stopDelegatedTasks: false,
            });
            // The replay harness supplies a minimal worker-side thread service.
            // Exercise the real tree-stop service explicitly.
            yield* threads.stopDelegatedTasks({
              threadId: parentThreadId,
              commandId: CommandId.make("stop-conversation-before-late-tool"),
            });
            const stoppedRunIds = [
              original.id,
              ...admitted.map((task) => task.childRunId!),
              inheritedReceipt.childRunId!,
            ];
            for (const [index, runId] of stoppedRunIds.entries()) {
              const stoppedThread =
                index === 0
                  ? parentThreadId
                  : index <= admitted.length
                    ? admitted[index - 1]!.childThreadId!
                    : inheritedReceipt.childThreadId!;
              yield* threads
                .streamStoredEventsFrom({
                  threadId: stoppedThread,
                  afterSequence: 0,
                  eventType: "run.updated",
                })
                .pipe(
                  Stream.filter(
                    ({ event }) =>
                      event.type === "run.updated" &&
                      event.payload.id === runId &&
                      ["interrupted", "cancelled"].includes(event.payload.status),
                  ),
                  Stream.runHead,
                );
            }
            for (const taskId of [
              ...admitted.map((task) => task.taskId!),
              inheritedReceipt.taskId!,
            ])
              yield* threads
                .streamStoredEventsFrom({
                  threadId: parentThreadId,
                  afterSequence: 0,
                  eventType: "subagent.updated",
                })
                .pipe(
                  Stream.filter(
                    ({ event }) =>
                      event.type === "subagent.updated" &&
                      event.payload.id === taskId &&
                      ["completed", "failed", "cancelled", "interrupted"].includes(
                        event.payload.status,
                      ),
                  ),
                  Stream.runHead,
                );
            expect(
              isLiveCallerShell(yield* threads.getThreadShell(parentThreadId), codexInstanceId),
            ).toBe(false);
            expect(
              (yield* invoke({
                threadId: parentThreadId,
                message: "A late provider must not escape Stop",
                clientRequestId: "late-after-stop",
                delegation: {},
              })).isError,
            ).toBe(true);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
            ).toHaveLength(5);
            expect(
              (yield* invoke({
                threadId: parentThreadId,
                message: "Research releases",
                clientRequestId: "independent-0",
                delegation: {},
              })).isError,
            ).not.toBe(true);
            for (const unauthorizedScope of [
              { ...scope, capabilities: new Set<McpInvocationContext.McpCapability>() },
              {
                ...scope,
                client: {
                  sessionId: "read-only",
                  label: "Read only",
                  access: "read-only" as const,
                },
              },
            ])
              expect(
                (yield* invoke(
                  {
                    threadId: parentThreadId,
                    message: "Research releases",
                    clientRequestId: "independent-0",
                    delegation: {},
                  },
                  unauthorizedScope,
                )).isError,
              ).toBe(true);
          }).pipe(Effect.provide(layer));
        }),
      ),
  );
  it.live(
    "binds external delegation, retry, snapshot recovery and cancellation to a real parent without a provider caller",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("external-mcp-task");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const registry = ProviderAdapterRegistry.layerFromAdapters([
            makeDeterministicAdapter({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              capabilities: CodexProviderCapabilitiesV2,
              capturedTurns,
              shouldComplete: () => false,
              response: () => "fixture",
            }),
          ]);
          const runtime = ProviderReplayHarness.layerWithRegistry(
            {
              name: "external-mcp-task",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            registry,
            { runEffectWorker: false, projectServiceLayer: layerFixtureProject(cwd) },
          );
          const domain = Layer.mergeAll(
            runtime,
            EffectOutbox.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
            ThreadManagementService.layer.pipe(
              Layer.provide(runtime),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              ),
            ),
          );
          const preparations = yield* Queue.unbounded<{
            started: Deferred.Deferred<void>;
            release: Deferred.Deferred<void>;
          }>();
          const preparedRuns = yield* Ref.make(0);
          const steerGate = yield* Ref.make<
            | {
                readonly childThreadId: ThreadId;
                readonly started: Deferred.Deferred<void>;
                readonly release: Deferred.Deferred<void>;
              }
            | undefined
          >(undefined);
          const controlledThreads = Layer.effect(
            ThreadManagementService.ThreadManagementService,
            Effect.gen(function* () {
              const actual = yield* ThreadManagementService.ThreadManagementService;
              return ThreadManagementService.ThreadManagementService.of({
                ...actual,
                dispatch: (command) =>
                  Effect.gen(function* () {
                    const gate = yield* Ref.modify(steerGate, (current) =>
                      command.type === "message.dispatch" &&
                      current?.childThreadId === command.threadId
                        ? ([current, undefined] as const)
                        : ([undefined, current] as const),
                    );
                    if (gate !== undefined) {
                      yield* Deferred.succeed(gate.started, undefined);
                      yield* Deferred.await(gate.release);
                    }
                    return yield* actual.dispatch(command);
                  }),
              });
            }),
          ).pipe(Layer.provide(domain));
          const layer = layerLocalToolkit.pipe(
            Layer.provide(controlledThreads),
            Layer.provide(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                prepareRun: () => Ref.update(preparedRuns, (count) => count + 1),
              }),
            ),
            Layer.provide(
              Layer.mock(GitVcsDriver.GitVcsDriver)({
                resolveCommit: ({ revision }) =>
                  revision !== "HEAD"
                    ? Effect.succeed({ commitSha: revision })
                    : Effect.gen(function* () {
                        const gate = yield* Queue.take(preparations);
                        yield* Deferred.succeed(gate.started, undefined);
                        yield* Deferred.await(gate.release);
                        return { commitSha: "a".repeat(40) };
                      }),
              }),
            ),
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provideMerge(domain),
            Layer.provide(registry),
            Layer.provide(
              ProviderRegistryMock.layer([
                makeProviderSnapshot({
                  instanceId: codexInstanceId,
                  driver: ProviderDriverKind.make("codex"),
                  model: codexModel,
                }),
              ]),
            ),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(layerUnusedScheduledTaskStub),
            Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
            Layer.provide(layerFixtureProject(cwd)),
            Layer.provideMerge(
              SecretRequests.layer.pipe(
                Layer.provide(layerMemorySecretStore),
                Layer.provide(domain),
              ),
            ),
            Layer.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layer,
                Layer.succeed(SecretResolver.SecretResolver, {
                  read: (references) => Effect.succeed(references.map(() => undefined)),
                  invalidate: () => Effect.void,
                  label: (provider) => Effect.succeed(provider),
                }),
              ),
            ),
          );
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const server = yield* McpServer.McpServer;
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("external:create"),
              threadId: parentThreadId,
              projectId,
              title: "External parent",
              createdBy: "user",
              creationSource: "web",
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("external:start"),
              threadId: parentThreadId,
              messageId: MessageId.make("external:start"),
              text: "Controlled parent",
              createdBy: "user",
              creationSource: "web",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "start_immediately" },
            });
            const parent = yield* orchestrator.getThreadProjection(parentThreadId);
            const run = parent.runs[0];
            if (!run || run.rootNodeId === null)
              return yield* Effect.die("Missing real parent root");
            const scope: McpInvocationContext.McpInvocationScope = {
              environmentId: EnvironmentId.make("external-fixture"),
              capabilities: new Set(["orchestration"]),
              requestNamespace: "client:external-fixture",
              issuedAt: 0,
              thread: undefined,
              client: {
                sessionId: "external-fixture",
                label: "Jarvis fixture",
                access: "full-access",
              },
            };
            const binding = {
              environmentId: scope.environmentId,
              projectId,
              parentThreadId,
              parentRunId: run.id,
              parentRootNodeId: run.rootNodeId,
            };
            const invoke = (name: string, args: Record<string, unknown>, invocation = scope) =>
              server
                .callTool({ name, arguments: args })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
                  Effect.provideService(McpSchema.McpServerClient, client),
                );
            const request = {
              ...binding,
              task: "Controlled child",
              clientRequestId: "external-delegate-one",
              target: { providerInstanceId: codexInstanceId, model: codexModel },
            };
            const accepted = yield* invoke("external_delegate_task", request);
            expect(accepted.isError).not.toBe(true);
            const task = yield* decodeDelegateTaskResult(accepted.structuredContent);
            const repeated = yield* invoke("external_delegate_task", request);
            expect(repeated.structuredContent).toMatchObject({
              taskId: task.taskId,
              childThreadId: task.childThreadId,
              childRunId: task.childRunId,
            });
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
            ).toHaveLength(1);
            expect(
              declaredFailure(
                yield* invoke("external_delegate_task", {
                  ...request,
                  task: "Changed body under the same key",
                }),
              )?.code,
            ).toBe("invalid_request");
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
            ).toHaveLength(1);
            expect(
              (yield* orchestrator.getThreadProjection(task.childThreadId)).thread.lineage,
            ).toMatchObject({ parentThreadId, relationshipToParent: "subagent" });
            const readOnly = {
              ...scope,
              client: { ...scope.client!, access: "read-only" as const },
            };
            expect(
              declaredFailure(
                yield* invoke(
                  "external_delegate_task",
                  { ...request, clientRequestId: "read-only" },
                  readOnly,
                ),
              )?.code,
            ).toBe("capability_denied");
            expect(
              declaredFailure(
                yield* invoke("external_delegate_task", {
                  ...request,
                  clientRequestId: "wrong-root",
                  parentRootNodeId: task.taskId,
                }),
              )?.code,
            ).toBe("parent_not_active");
            expect(
              declaredFailure(
                yield* invoke("external_delegate_task", {
                  ...request,
                  clientRequestId: "wrong-env",
                  environmentId: "other",
                }),
              )?.code,
            ).toBe("capability_denied");
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
            ).toHaveLength(1);
            const selected = { ...binding, taskId: task.taskId };
            const first = yield* invoke("external_task_events", selected, readOnly);
            expect(first.isError).not.toBe(true);
            expect(first.structuredContent).toMatchObject({
              task: { taskId: task.taskId },
              snapshot: { kind: "snapshot", projection: { thread: { id: task.childThreadId } } },
              timedOut: false,
            });
            const initialEvents = yield* decodeOrchestratorMcpExternalTaskEventsResult(
              first.structuredContent,
            );
            if (initialEvents.snapshot.kind !== "snapshot")
              return yield* Effect.die("Missing canonical snapshot");
            // Persisting can race subscription acquisition. The canonical stream
            // must recover either order without a lost wake or a replay claim.
            const changedEvents = yield* invoke(
              "external_task_events",
              {
                ...selected,
                afterSequence: initialEvents.snapshot.snapshotSequence,
                timeoutMs: 30_000,
              },
              readOnly,
            ).pipe(Effect.forkChild);
            yield* orchestrator.dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("external:child-metadata"),
              threadId: task.childThreadId,
              title: "Changed while observing",
            });
            const observedChange = yield* decodeOrchestratorMcpExternalTaskEventsResult(
              (yield* Fiber.join(changedEvents)).structuredContent,
            );
            expect(observedChange.timedOut).toBe(false);
            expect(observedChange.snapshot).toMatchObject({
              kind: "snapshot",
              projection: { thread: { title: "Changed while observing" } },
            });
            if (observedChange.snapshot.kind !== "snapshot")
              return yield* Effect.die("Missing changed snapshot");
            expect(observedChange.snapshot.snapshotSequence).toBeGreaterThan(
              initialEvents.snapshot.snapshotSequence,
            );
            const ahead = yield* invoke(
              "external_task_events",
              { ...selected, afterSequence: Number.MAX_SAFE_INTEGER },
              readOnly,
            );
            expect(ahead.structuredContent).toMatchObject({
              snapshot: { kind: "snapshot" },
              timedOut: false,
            });
            const reauthorized = {
              ...scope,
              requestNamespace: "client:new-session",
              client: { ...scope.client!, sessionId: "new-session" },
            };
            expect(
              (yield* invoke("external_task_status", selected, reauthorized)).structuredContent,
            ).toMatchObject({ taskId: task.taskId });
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
            ).toHaveLength(1);
            const stopped = yield* invoke("external_task_cancel", {
              ...selected,
              clientRequestId: "stop-before-provider",
            });
            expect(stopped.isError).not.toBe(true);
            const status = yield* invoke("external_task_status", selected);
            expect(status.structuredContent).toMatchObject({
              taskId: task.taskId,
              status: "interrupted",
            });
            expect(yield* Ref.get(capturedTurns)).toHaveLength(0);
            const staleSteer = yield* invoke("external_task_steer", {
              ...selected,
              childRunId: task.childRunId,
              clientRequestId: "stale-steer",
              message: "Do not start a new run",
            });
            expect(staleSteer.isError).toBe(true);
            expect((yield* orchestrator.getThreadProjection(task.childThreadId)).runs).toHaveLength(
              1,
            );
            // Completed differs from interrupted: the UI's canonical late-steer
            // fallback must not silently turn this targeted external operation
            // into a fresh child run. Use real stored terminal state, no worker.
            const completedCall = yield* invoke("external_delegate_task", {
              ...request,
              clientRequestId: "completed-steer-target",
            });
            const completedTask = yield* decodeDelegateTaskResult(completedCall.structuredContent);
            const markCompleted = (
              childThreadId: ThreadId,
              childRunId: RunId | null,
              key: string,
            ) =>
              Effect.gen(function* () {
                const projection = yield* orchestrator.getThreadProjection(childThreadId);
                const run = projection.runs.find((candidate) => candidate.id === childRunId);
                const root = projection.nodes.find((node) => node.id === run?.rootNodeId);
                if (run === undefined || root === undefined)
                  return yield* Effect.die("Missing actual completed-target run/root");
                const finishedAt = yield* DateTime.now;
                yield* (yield* EventSink.EventSinkV2).write({
                  commandId: CommandId.make(`external:${key}:complete`),
                  events: [
                    {
                      id: EventId.make(`external:${key}:root`),
                      type: "node.updated",
                      threadId: childThreadId,
                      occurredAt: finishedAt,
                      payload: { ...root, status: "completed", completedAt: finishedAt },
                    },
                    {
                      id: EventId.make(`external:${key}:run`),
                      type: "run.updated",
                      threadId: childThreadId,
                      occurredAt: finishedAt,
                      payload: {
                        ...run,
                        status: "completed",
                        startedAt: finishedAt,
                        completedAt: finishedAt,
                      },
                    },
                  ],
                });
                return projection;
              });
            const completedChild = yield* markCompleted(
              completedTask.childThreadId,
              completedTask.childRunId,
              "already-completed",
            );
            const completedSteer = yield* invoke("external_task_steer", {
              ...binding,
              taskId: completedTask.taskId,
              childRunId: completedTask.childRunId,
              clientRequestId: "completed-target-steer",
              message: "Do not create another run",
            });
            expect(
              (yield* orchestrator.getThreadProjection(completedTask.childThreadId)).runs,
              "completed child targeted steering must not create another run",
            ).toHaveLength(completedChild.runs.length);
            expect(
              completedSteer.isError,
              "completed target must reject strict external steering",
            ).toBe(true);
            const outbox = yield* EffectOutbox.EffectOutboxV2;
            const externalSteerCommand = (key: string) =>
              CommandId.make(
                `command:mcp:${encodeURIComponent(scope.requestNamespace)}:external-task-steer:${encodeURIComponent(key)}`,
              );
            expect(
              yield* outbox.listByCommandId(externalSteerCommand("completed-target-steer")),
            ).toHaveLength(0);

            // An omitted option preserves the existing UI's late-input fallback.
            const uiCommandId = CommandId.make("external:normal-ui-late-steer");
            if (completedTask.childRunId === null)
              return yield* Effect.die("Missing UI fallback target");
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: uiCommandId,
              threadId: completedTask.childThreadId,
              messageId: MessageId.make("external:normal-ui-late-steer"),
              text: "Normal UI preserves this late input",
              createdBy: "user",
              creationSource: "web",
              attachments: [],
              dispatchMode: { type: "steer_active", targetRunId: completedTask.childRunId },
            });
            expect(
              (yield* orchestrator.getThreadProjection(completedTask.childThreadId)).runs,
            ).toHaveLength(completedChild.runs.length + 1);
            expect((yield* outbox.listByCommandId(uiCommandId)).length).toBeGreaterThan(0);

            const racingCall = yield* invoke("external_delegate_task", {
              ...request,
              clientRequestId: "completion-race-target",
            });
            const racingTask = yield* decodeDelegateTaskResult(racingCall.structuredContent);
            const gate = {
              childThreadId: racingTask.childThreadId,
              started: yield* Deferred.make<void>(),
              release: yield* Deferred.make<void>(),
            };
            yield* Ref.set(steerGate, gate);
            const racingSteer = yield* invoke("external_task_steer", {
              ...binding,
              taskId: racingTask.taskId,
              childRunId: racingTask.childRunId,
              clientRequestId: "complete-after-preflight",
              message: "Refuse this if completion wins the dispatch race",
            }).pipe(Effect.forkChild);
            yield* Deferred.await(gate.started);
            const racingChild = yield* markCompleted(
              racingTask.childThreadId,
              racingTask.childRunId,
              "completion-between-preflight-dispatch",
            );
            yield* Deferred.succeed(gate.release, undefined);
            expect(
              (yield* Fiber.join(racingSteer)).isError,
              "completion after service preflight must reject at canonical dispatch",
            ).toBe(true);
            expect(
              (yield* orchestrator.getThreadProjection(racingTask.childThreadId)).runs,
            ).toHaveLength(racingChild.runs.length);
            expect(
              yield* outbox.listByCommandId(externalSteerCommand("complete-after-preflight")),
            ).toHaveLength(0);

            const receiptCall = yield* invoke("external_delegate_task", {
              ...request,
              clientRequestId: "steering-receipt-target",
            });
            const receiptTask = yield* decodeDelegateTaskResult(receiptCall.structuredContent);
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* worker.drain();
            const runningChild = yield* waitForProjection(
              orchestrator,
              receiptTask.childThreadId,
              (projection) => projection.providerTurns.some((turn) => turn.status === "running"),
            );
            const providerTurn = runningChild.providerTurns.find(
              (turn) => turn.status === "running",
            )!;
            for (const status of ["completed", "failed"] as const) {
              const key = `steering-receipt-${status}`;
              const steerInput = {
                ...binding,
                taskId: receiptTask.taskId,
                childRunId: receiptTask.childRunId,
                clientRequestId: key,
                message: `Correction with ${status} delivery`,
              };
              const pending = yield* invoke("external_task_steer", steerInput);
              expect(pending.isError).not.toBe(true);
              expect(pending.structuredContent).toMatchObject({ delivery: "accepted" });
              const pendingChild = yield* orchestrator.getThreadProjection(
                receiptTask.childThreadId,
              );
              const messageItem = pendingChild.turnItems.findLast(
                (item) => item.type === "user_message" && item.text === steerInput.message,
              );
              if (messageItem?.type !== "user_message")
                return yield* Effect.die("Missing actual steering message item");
              expect(messageItem.status).toBe("pending");
              const expected = {
                threadId: receiptTask.childThreadId,
                messageId: messageItem.messageId,
                runId: receiptTask.childRunId,
                status: "running",
                delivery: status === "completed" ? "steered" : "failed",
              };
              // This read regression consumes the same persisted settlement and receipt as the worker.
              yield* orchestrator.dispatch({
                type: "message.steering.settle",
                commandId: CommandId.make(
                  `${externalSteerCommand(key)}:steering-delivery-${status === "completed" ? "accepted" : "failed"}`,
                ),
                threadId: receiptTask.childThreadId,
                messageId: messageItem.messageId,
                providerTurnId: providerTurn.id,
                status,
              });
              for (const _repeat of [0, 1]) {
                const replay = yield* invoke("external_task_steer", steerInput);
                expect(replay.isError).not.toBe(true);
                expect(replay.structuredContent).toMatchObject(expected);
              }
              expect(
                (yield* orchestrator.getThreadProjection(receiptTask.childThreadId)).runs,
              ).toHaveLength(1);
            }

            // Stop, a replacement run, and a changed attempt root all happen after
            // the real service's preflight while its Git boundary is awaiting.
            for (const change of ["root", "run", "mode", "interaction", "stop"] as const) {
              const before = yield* orchestrator.getThreadProjection(parentThreadId);
              const active = before.runs.findLast(ThreadManagementService.isActiveRun);
              if (!active || active.rootNodeId === null)
                return yield* Effect.die("Missing race parent");
              const gate = {
                started: yield* Deferred.make<void>(),
                release: yield* Deferred.make<void>(),
              };
              yield* Queue.offer(preparations, gate);
              const pending = yield* invoke("external_delegate_task", {
                ...request,
                parentRunId: active.id,
                parentRootNodeId: active.rootNodeId,
                isolation: "worktree",
                clientRequestId: `await-race-${change}`,
              }).pipe(Effect.forkChild);
              yield* Deferred.await(gate.started);
              if (change === "root") {
                const root = before.nodes.find((node) => node.id === active.rootNodeId);
                if (!root) return yield* Effect.die("Missing real root node");
                const changedId = NodeId.make("node:external-new-attempt-root");
                const now = yield* DateTime.now;
                const sink = yield* EventSink.EventSinkV2;
                yield* sink.write({
                  commandId: CommandId.make("external:root-change"),
                  events: [
                    {
                      id: EventId.make("external:node-change"),
                      type: "node.updated",
                      threadId: parentThreadId,
                      occurredAt: now,
                      payload: { ...root, id: changedId, rootNodeId: changedId },
                    },
                    {
                      id: EventId.make("external:run-change"),
                      type: "run.updated",
                      threadId: parentThreadId,
                      occurredAt: now,
                      payload: { ...active, rootNodeId: changedId },
                    },
                  ],
                });
                expect(
                  (yield* orchestrator.getThreadProjection(parentThreadId)).runs.find(
                    (candidate) => candidate.id === active.id,
                  )?.rootNodeId,
                ).toBe(changedId);
              } else if (change === "mode") {
                yield* orchestrator.dispatch({
                  type: "thread.runtime-mode.set",
                  commandId: CommandId.make("external:lower-parent-mode"),
                  threadId: parentThreadId,
                  runtimeMode: "approval-required",
                });
              } else if (change === "interaction") {
                yield* orchestrator.dispatch({
                  type: "thread.interaction-mode.set",
                  commandId: CommandId.make("external:lower-parent-interaction"),
                  threadId: parentThreadId,
                  interactionMode: "plan",
                });
              } else {
                yield* orchestrator.dispatch({
                  type: "thread.stop",
                  commandId: CommandId.make(`external:${change}:stop`),
                  threadId: parentThreadId,
                });
                if (change === "run")
                  yield* orchestrator.dispatch({
                    type: "message.dispatch",
                    commandId: CommandId.make("external:replace-run"),
                    threadId: parentThreadId,
                    messageId: MessageId.make("external:replace-run"),
                    text: "New controlled run",
                    createdBy: "user",
                    creationSource: "web",
                    attachments: [],
                    modelSelection: codexSelection,
                    dispatchMode: { type: "start_immediately" },
                  });
              }
              yield* Deferred.succeed(gate.release, undefined);
              const refused = yield* Fiber.join(pending);
              expect(refused.isError, `canonical refusal after awaited ${change} change`).toBe(
                true,
              );
              expect(
                (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
              ).toHaveLength(before.subagents.length);
              expect(yield* Ref.get(preparedRuns)).toBe(0);
              const outbox = yield* EffectOutbox.EffectOutboxV2;
              const rejectedCommandId = CommandId.make(
                `command:mcp:${encodeURIComponent(scope.requestNamespace)}:external-delegate-task:await-race-${change}`,
              );
              expect(yield* outbox.listByCommandId(rejectedCommandId)).toHaveLength(0);
              if (change === "root")
                expect(
                  (yield* invoke("external_task_status", selected)).structuredContent,
                ).toMatchObject({ taskId: task.taskId, status: "interrupted" });
            }
          }).pipe(Effect.provide(layer));
        }),
      ),
  );
  const delegationScenario = (scenario: "mcp" | "late" | "fanout") => {
    const run = () =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("orchestrator-mcp-toolkit");
          const foreignProjectId = ProjectId.make("project:mcp-foreign");
          const projectLayer = layerFixtureProject(cwd, [projectId, foreignProjectId]);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const steerReceivedGates = new Map<string, Deferred.Deferred<void>>();
          const followupPrompt = "Confirm the delegated API boundary remains inspected.";
          const followupGate = yield* Deferred.make<void>();
          const parentTerminalGates = new Map<ThreadId, Deferred.Deferred<void>>();
          const deliveryTerminalGates = new Map<ThreadId, Deferred.Deferred<void>>();
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeDeterministicAdapter({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              capabilities: {
                ...CodexProviderCapabilitiesV2,
                turns: { ...CodexProviderCapabilitiesV2.turns, supportsActiveSteering: false },
              },
              capturedTurns,
              shouldComplete: (turn) =>
                turn.threadId !== parentThreadId &&
                providerPrompt(turn.message.text) !== cancellationPrompt,
              terminalGate: (turn) =>
                providerPrompt(turn.message.text).startsWith("Delegated task") ||
                providerPrompt(turn.message.text).startsWith("Delegated tasks")
                  ? deliveryTerminalGates.get(turn.threadId)
                  : parentTerminalGates.get(turn.threadId),
              response: (turn) => `Codex completed: ${providerPrompt(turn.message.text)}`,
            }),
            makeDeterministicAdapter({
              instanceId: claudeInstanceId,
              driver: ProviderDriverKind.make("claudeAgent"),
              capabilities: ClaudeProviderCapabilitiesV2,
              capturedTurns,
              shouldComplete: (turn) => providerPrompt(turn.message.text) !== cancellationPrompt,
              terminalGate: (turn) => {
                const prompt = providerPrompt(turn.message.text);
                if (prompt === followupPrompt) return followupGate;
                return prompt.startsWith("Delegated task")
                  ? deliveryTerminalGates.get(turn.threadId)
                  : parentTerminalGates.get(turn.threadId);
              },
              response: (turn) =>
                providerPrompt(turn.message.text) === delegatedPrompt
                  ? delegatedResult
                  : `Claude completed: ${providerPrompt(turn.message.text)}`,
              steerReceived: (steer) => steerReceivedGates.get(providerPrompt(steer.message.text)),
            }),
          ]);
          const continuationOffers = yield* SubscriptionRef.make<
            ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
          >([]);
          const layerContinuationProbe = Layer.succeed(
            ProviderContinuationRequests.ProviderContinuationRequests,
            {
              offer: (request) =>
                SubscriptionRef.update(continuationOffers, (existing) => [...existing, request]),
              take: Effect.never,
            },
          );
          type CompletionDelivery = Pick<
            OrchestrationV2DelegatedCompletionDelivery,
            "generation" | "messageId"
          >;
          const continuationDeliveriesFor = (
            offers: ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>,
            threadId: ThreadId,
            parentRunId: RunId,
          ) => {
            const deliveries = new Map<string, CompletionDelivery>();
            for (const offer of offers) {
              const delivery = offer.delegatedCompletion;
              if (offer.threadId === threadId && delivery?.parentRunId === parentRunId) {
                // Recovery can offer the same reserved delivery again before it is consumed.
                deliveries.set(`${delivery.generation}:${delivery.messageId}`, {
                  generation: delivery.generation,
                  messageId: delivery.messageId,
                });
              }
            }
            return [...deliveries.values()];
          };
          const waitForContinuationOffers = (
            threadId: ThreadId,
            parentRunId: RunId,
            expected: ReadonlyArray<CompletionDelivery>,
          ) =>
            SubscriptionRef.changes(continuationOffers).pipe(
              Stream.map((offers) => continuationDeliveriesFor(offers, threadId, parentRunId)),
              Stream.filter((deliveries) =>
                expected.every((delivery) =>
                  deliveries.some(
                    (offered) =>
                      offered.messageId === delivery.messageId &&
                      offered.generation === delivery.generation,
                  ),
                ),
              ),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
          const expectOffersToStay = (
            threadId: ThreadId,
            parentRunId: RunId,
            expected: ReadonlyArray<CompletionDelivery>,
          ) =>
            Effect.gen(function* () {
              const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
              yield* worker.drain();
              const deliveries = continuationDeliveriesFor(
                yield* SubscriptionRef.get(continuationOffers),
                threadId,
                parentRunId,
              );
              expect(deliveries).toEqual(
                expected.map(({ generation, messageId }) => ({ generation, messageId })),
              );
            });
          const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
            {
              name: "orchestrator-mcp-toolkit",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
            { projectServiceLayer: projectLayer },
          ).pipe(Layer.provide(layerContinuationProbe));
          const layerOrchestration = Layer.mergeAll(
            layerOrchestrator,
            EffectOutbox.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
            ThreadManagementService.layer.pipe(
              Layer.provide(layerOrchestrator),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              ),
            ),
          );
          const layerProviderRegistry = ProviderRegistryMock.layer([
            makeProviderSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: codexModel,
              optionDescriptors: [
                {
                  id: "reasoning",
                  label: "Reasoning effort",
                  type: "select",
                  options: [
                    { id: "low", label: "Low" },
                    { id: "medium", label: "Medium" },
                    { id: "high", label: "High" },
                  ],
                },
              ],
            }),
            makeProviderSnapshot({
              instanceId: claudeInstanceId,
              driver: ProviderDriverKind.make("claudeAgent"),
              model: claudeModel,
            }),
            makeProviderSnapshot({
              instanceId: ProviderInstanceId.make("opencode"),
              driver: ProviderDriverKind.make("opencode"),
              model: "opencode/test",
            }),
          ]);
          const scheduledStore = yield* Ref.make<ReadonlyArray<ScheduledTask>>([]);
          const layerScheduledTaskStub = Layer.succeed(
            ScheduledTaskService.ScheduledTaskService,
            ScheduledTaskService.ScheduledTaskService.of({
              list: () => Ref.get(scheduledStore).pipe(Effect.map((tasks) => ({ tasks }))),
              subscribeList: () => Stream.empty,
              upsert: (input) =>
                Effect.gen(function* () {
                  const task = scheduledTaskFromUpsert(input);
                  yield* Ref.update(scheduledStore, (all) => [
                    ...all.filter((candidate) => candidate.id !== task.id),
                    task,
                  ]);
                  return { task };
                }),
              setEnabled: () =>
                Effect.die("ScheduledTaskService.setEnabled is unused in this test"),
              delete: (input) =>
                Ref.update(scheduledStore, (all) =>
                  all.filter((candidate) => candidate.id !== input.id),
                ).pipe(Effect.as({ id: input.id })),
              deleteForThread: () => Effect.die("unused in this test"),
              moveThreadTasks: () => Effect.die("unused in this test"),
              runNow: () => Effect.die("ScheduledTaskService.runNow is unused in this test"),
              rotateWebhookToken: () => Effect.die("unused in this test"),
              listWebhookDeliveries: () => Effect.die("unused in this test"),
              getWebhookDelivery: () => Effect.die("unused in this test"),
              triggerWebhook: () => Effect.die("unused in this test"),
            }),
          );
          const layerTest = Layer.merge(
            layerOrchestratorToolkit,
            McpHttpServer.layerThreadToolkit,
          ).pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provideMerge(layerOrchestration),
            Layer.provide(layerRegistry),
            Layer.provide(layerProviderRegistry),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(layerScheduledTaskStub),
            Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
            Layer.provide(projectLayer),
            Layer.provideMerge(
              SecretRequests.layer.pipe(
                Layer.provide(layerMemorySecretStore),
                Layer.provide(layerOrchestration),
              ),
            ),
            Layer.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layer,
                Layer.succeed(SecretResolver.SecretResolver, {
                  read: (references) => Effect.succeed(references.map(() => undefined)),
                  invalidate: () => Effect.void,
                  label: (provider) => Effect.succeed(provider),
                }),
              ),
            ),
          );

          const taskFromDispatch = (
            result: Effect.Success<ReturnType<Orchestrator.OrchestratorV2Shape["dispatch"]>>,
          ) => {
            const taskEvent = result.storedEvents.find(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.origin === "app_owned",
            );
            if (taskEvent?.event.type !== "subagent.updated") {
              throw new Error("Delegated task projection missing.");
            }
            return taskEvent.event.payload;
          };
          const mcp = Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const server = yield* McpServer.McpServer;
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-parent:create"),
              threadId: parentThreadId,
              projectId,
              title: "MCP parent",
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-parent:start"),
              threadId: parentThreadId,
              messageId: MessageId.make("message:mcp-parent:start"),
              text: parentPrompt,
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "start_immediately" },
            });
            const parent = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.runs.some((run) => run.status === "running") &&
                projection.providerTurns.some((turn) => turn.status === "running"),
            );
            const parentRun = parent.runs[0];
            expect(parentRun?.status).toBe("running");

            const invocation: McpInvocationContext.McpInvocationScope = {
              environmentId: EnvironmentId.make("environment:mcp-orchestrator"),
              requestNamespace: "mcp-provider-session-parent",
              thread: {
                threadId: parentThreadId,
                providerSessionId: "mcp-provider-session-parent",
                providerInstanceId: codexInstanceId,
              },
              client: undefined,
              capabilities: new Set(["orchestration"]),
              issuedAt: 1,
            };
            const invokeAs = (
              callScope: McpInvocationContext.McpInvocationScope,
              name: string,
              args: Record<string, unknown>,
            ) =>
              server
                .callTool({ name, arguments: args })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, callScope),
                  Effect.provideService(McpSchema.McpServerClient, client),
                );
            const invoke = (name: string, args: Record<string, unknown>) =>
              invokeAs(invocation, name, args);

            const deferredSettle = yield* invoke("t3_thread_organize", { action: "settle" });
            expect(deferredSettle.isError).toBe(false);
            expect(deferredSettle.structuredContent).toEqual({ settlesWhenTurnEnds: true });
            const afterDeferredSettle = yield* orchestrator.getThreadProjection(parentThreadId);
            expect(afterDeferredSettle.thread.settledOverride).not.toBe("settled");
            expect(afterDeferredSettle.runs.find((run) => run.id === parentRun?.id)?.status).toBe(
              "running",
            );

            const pinned = yield* invoke("t3_thread_organize", { action: "pin" });
            expect(pinned.isError).toBe(false);
            expect(pinned.structuredContent).toHaveProperty("sequence");
            expect((yield* orchestrator.getThreadShell(parentThreadId))?.pinnedAt).not.toBeNull();
            yield* invoke("t3_thread_organize", { action: "unpin" });
            expect((yield* orchestrator.getThreadShell(parentThreadId))?.pinnedAt).toBeNull();

            if (parentRun === undefined || parentRun.rootNodeId === null) {
              return yield* Effect.die(new Error("Parent run missing."));
            }
            for (const action of ["edit", "cancel"]) {
              const refusedQueueMutation = yield* invoke("t3_queue", {
                action,
                queuedRunId: parentRun.id,
                ...(action === "edit" ? { text: "Keep the active turn." } : {}),
              });
              expect(refusedQueueMutation.isError).toBe(true);
              expect(refusedQueueMutation.structuredContent).toBeUndefined();
              expect(declaredFailure(refusedQueueMutation)).toEqual({
                _tag: "OrchestratorMcpFailure",
                code: "orchestration_error",
                message: `Run ${parentRun.id} is not queued.`,
              });
            }

            let parentRootNodeId = parentRun.rootNodeId;
            const queueAutomaticCompletion = (suffix: string, taskText: string) =>
              Effect.gen(function* () {
                const current = yield* orchestrator.getThreadProjection(parentThreadId);
                const owner = current.runs.find((run) => run.id === parentRun.id);
                if (owner?.rootNodeId === null || owner === undefined)
                  return yield* Effect.die(new Error("Current parent root missing."));
                parentRootNodeId = owner.rootNodeId;
                const delegated = yield* orchestrator.dispatch({
                  type: "delegated_task.request",
                  createdBy: "agent",
                  creationSource: "mcp",
                  commandId: CommandId.make(`command:mcp-parent:${suffix}:delegate`),
                  parentThreadId,
                  parentRunId: parentRun.id,
                  parentNodeId: parentRootNodeId,
                  task: taskText,
                  modelSelection: claudeSelection,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  completionWake: "always",
                });
                const taskEvent = delegated.storedEvents.find(
                  (stored) =>
                    stored.event.type === "subagent.updated" &&
                    stored.event.payload.origin === "app_owned",
                );
                if (taskEvent?.event.type !== "subagent.updated") {
                  return yield* Effect.die(
                    new Error(`Automatic completion task ${suffix} was not created.`),
                  );
                }
                const task = taskEvent.event.payload;
                const reserved = yield* waitForProjection(
                  orchestrator,
                  parentThreadId,
                  (projection) => {
                    const delivery = projection.runs.find((run) => run.id === parentRun.id)
                      ?.delegatedCompletion?.delivery;
                    return (
                      projection.subagents.find((candidate) => candidate.id === task.id)?.status ===
                        "completed" &&
                      delivery !== undefined &&
                      delivery !== null &&
                      delivery.taskIds.includes(task.id)
                    );
                  },
                );
                const delivery = reserved.runs.find((run) => run.id === parentRun.id)
                  ?.delegatedCompletion?.delivery;
                if (delivery === undefined || delivery === null) {
                  return yield* Effect.die(
                    new Error(`Automatic completion delivery ${suffix} was not reserved.`),
                  );
                }
                yield* orchestrator.dispatch({
                  type: "message.dispatch",
                  createdBy: "agent",
                  creationSource: "server",
                  commandId: CommandId.make(`command:mcp-parent:${suffix}:dispatch`),
                  threadId: parentThreadId,
                  messageId: delivery.messageId,
                  text: "Delegated task reached a terminal state.",
                  attachments: [],
                  modelSelection: codexSelection,
                  dispatchMode: { type: "queue_after_active" },
                  delegatedCompletion: {
                    parentRunId: parentRun.id,
                    generation: delivery.generation,
                    taskIds: delivery.taskIds,
                  },
                });
                const queued = yield* waitForProjection(
                  orchestrator,
                  parentThreadId,
                  (projection) =>
                    projection.runs.some(
                      (run) => run.userMessageId === delivery.messageId && run.status === "queued",
                    ),
                );
                const queuedRun = queued.runs.find(
                  (run) => run.userMessageId === delivery.messageId,
                );
                if (queuedRun === undefined) {
                  return yield* Effect.die(
                    new Error(`Automatic completion delivery ${suffix} was not queued.`),
                  );
                }
                return { task, delivery, queuedRun };
              });

            const coalescedTask = (suffix: string) =>
              orchestrator.dispatch({
                type: "delegated_task.request",
                createdBy: "agent",
                creationSource: "mcp",
                commandId: CommandId.make(`command:mcp-parent:coalesced-${suffix}`),
                parentThreadId,
                parentRunId: parentRun.id,
                parentNodeId: parentRootNodeId,
                task: `Complete coalesced task ${suffix}.`,
                modelSelection: claudeSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                completionWake: "always",
              });
            const firstCoalesced = yield* coalescedTask("one");
            const secondCoalesced = yield* coalescedTask("two");
            const coalescedTaskIds = [firstCoalesced, secondCoalesced].map((result) => {
              const taskEvent = result.storedEvents.find(
                (stored) =>
                  stored.event.type === "subagent.updated" &&
                  stored.event.payload.origin === "app_owned",
              );
              if (taskEvent?.event.type !== "subagent.updated") {
                throw new Error("Coalesced delegated task projection missing.");
              }
              return taskEvent.event.payload.id;
            });
            const coalescedProjection = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                coalescedTaskIds.every(
                  (taskId) =>
                    projection.subagents.find((task) => task.id === taskId)?.status === "completed",
                ) &&
                projection.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion !==
                  undefined,
            );
            const coalescedCohort = coalescedProjection.runs.find(
              (run) => run.id === parentRun.id,
            )?.delegatedCompletion;
            expect(coalescedCohort?.delivery?.taskIds).toEqual(
              expect.arrayContaining(coalescedTaskIds),
            );
            expect(coalescedCohort?.delivery?.taskIds).toHaveLength(2);
            if (coalescedCohort?.delivery === undefined || coalescedCohort.delivery === null) {
              return yield* Effect.die(new Error("Coalesced delivery reservation missing."));
            }
            const coalescedDelivery = coalescedCohort.delivery;
            yield* waitForContinuationOffers(parentThreadId, parentRun.id, [coalescedDelivery]);
            yield* expectOffersToStay(parentThreadId, parentRun.id, [coalescedDelivery]);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:mcp-parent:dispatch-coalesced-delivery"),
              threadId: parentThreadId,
              messageId: coalescedDelivery.messageId,
              text: "Delegated tasks reached terminal states.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: {
                parentRunId: parentRun.id,
                generation: coalescedDelivery.generation,
                taskIds: coalescedDelivery.taskIds,
              },
            });
            const queuedCoalesced = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.runs.some(
                  (run) =>
                    run.userMessageId === coalescedDelivery.messageId && run.status === "queued",
                ),
            );
            const queuedCoalescedRun = queuedCoalesced.runs.find(
              (run) => run.userMessageId === coalescedDelivery.messageId,
            );
            expect(queuedCoalescedRun?.status).toBe("queued");
            if (queuedCoalescedRun === undefined) {
              return yield* Effect.die(new Error("Queued coalesced delivery missing."));
            }

            const completionEditError = yield* orchestrator
              .dispatch({
                type: "queued-run.edit",
                commandId: CommandId.make("command:mcp-parent:edit-coalesced-delivery"),
                threadId: parentThreadId,
                runId: queuedCoalescedRun.id,
                text: "Rewrite the automatic delivery.",
              })
              .pipe(Effect.flip);
            expect(completionEditError._tag).toBe("OrchestratorCommandRejectedError");
            const completionReorderError = yield* orchestrator
              .dispatch({
                type: "queued-run.reorder",
                commandId: CommandId.make("command:mcp-parent:reorder-coalesced-delivery"),
                threadId: parentThreadId,
                runId: queuedCoalescedRun.id,
                beforeRunId: null,
              })
              .pipe(Effect.flip);
            expect(completionReorderError._tag).toBe("OrchestratorDispatchError");
            const completionSteerError = yield* orchestrator
              .dispatch({
                type: "queued-message.promote-to-steer",
                commandId: CommandId.make("command:mcp-parent:steer-coalesced-delivery"),
                threadId: parentThreadId,
                queuedRunId: queuedCoalescedRun.id,
                targetRunId: parentRun.id,
              })
              .pipe(Effect.flip);
            expect(completionSteerError._tag).toBe("OrchestratorDispatchError");

            for (const taskId of coalescedTaskIds) {
              const statusCall = yield* invoke("task_status", { taskId });
              expect(statusCall.isError).toBe(false);
            }
            const acknowledgedCoalesced = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.runs.find((run) => run.id === queuedCoalescedRun.id)?.status ===
                  "cancelled" &&
                coalescedTaskIds.every(
                  (taskId) =>
                    projection.subagents.find((task) => task.id === taskId)?.completionDelivery
                      ?.state === "acknowledged",
                ),
            );
            expect(
              acknowledgedCoalesced.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion
                ?.delivery,
            ).toBeNull();
            yield* SubscriptionRef.set(continuationOffers, []);

            const directRead = yield* queueAutomaticCompletion(
              "direct-child-read",
              "Complete before a parent reads this child result directly.",
            );
            if (directRead.task.childThreadId === null) {
              return yield* Effect.die(new Error("Direct-read child thread missing."));
            }
            const directChildThreadId = directRead.task.childThreadId;
            const directChildWaitCall = yield* invoke("t3_thread_wait", {
              threadId: directChildThreadId,
              timeoutMs: 10_000,
            });
            const directChildWait = yield* decodeThreadWaitResult(
              directChildWaitCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(directChildWait).toMatchObject({
              threadId: directChildThreadId,
              status: "completed",
              timedOut: false,
            });
            const pendingAfterWait = yield* orchestrator.getThreadProjection(parentThreadId);
            expect(
              pendingAfterWait.subagents.find((task) => task.id === directRead.task.id)
                ?.completionDelivery?.state,
            ).toBe("claimed");
            expect(
              pendingAfterWait.runs.find((run) => run.id === directRead.queuedRun.id)?.status,
            ).toBe("queued");

            const childPromptReadCall = yield* invoke("t3_thread_read", {
              threadId: directChildThreadId,
              afterPosition: -1,
              limit: 1,
            });
            const childPromptRead = yield* decodeThreadReadResult(
              childPromptReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(childPromptRead.items.map((item) => item.type)).toEqual(["user_message"]);
            if (childPromptRead.nextPosition === null) {
              return yield* Effect.die(new Error("Direct-read child prompt position missing."));
            }
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === directRead.task.id,
              )?.completionDelivery?.state,
            ).toBe("claimed");

            const truncatedResultReadCall = yield* invoke("t3_thread_read", {
              threadId: directChildThreadId,
              afterPosition: childPromptRead.nextPosition,
              limit: 1,
              maxCharsPerItem: 1,
            });
            const truncatedResultRead = yield* decodeThreadReadResult(
              truncatedResultReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(truncatedResultRead.items).toMatchObject([
              { type: "assistant_message", textTruncated: true },
            ]);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === directRead.task.id,
              )?.completionDelivery?.state,
            ).toBe("claimed");

            const firstChunk = truncatedResultRead.items[0]!;
            expect(firstChunk.nextTextOffset).toBe(1);
            const remainderCall = yield* invoke("t3_thread_read", {
              threadId: directChildThreadId,
              itemId: firstChunk.itemId,
              textOffset: firstChunk.nextTextOffset,
              maxCharsPerItem: 50_000,
            });
            const remainder = yield* decodeThreadReadResult(remainderCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(remainder.items[0]?.nextTextOffset).toBeNull();
            expect(firstChunk.text + (remainder.items[0]?.text ?? "")).toBe(
              "Claude completed: Complete before a parent reads this child result directly.",
            );
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === directRead.task.id,
              )?.completionDelivery?.state,
            ).toBe("acknowledged");

            const terminalResultReadCall = yield* invoke("t3_thread_read", {
              threadId: directChildThreadId,
              afterPosition: childPromptRead.nextPosition,
              limit: 1,
            });
            const terminalResultRead = yield* decodeThreadReadResult(
              terminalResultReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(terminalResultRead.items).toMatchObject([
              {
                type: "assistant_message",
                text: "Claude completed: Complete before a parent reads this child result directly.",
                textTruncated: false,
              },
            ]);
            const longText = "界🧪\n".repeat(20_000) + "FINAL_CONSTRAINT";
            const childProjection = yield* orchestrator.getThreadProjection(directChildThreadId);
            const sourceItem = childProjection.turnItems.find(
              (item) => item.type === "user_message",
            )!;
            const oversizedItem = {
              ...sourceItem,
              id: TurnItemId.make("item:oversized-retrieval"),
              type: "assistant_message" as const,
              text: longText,
              streaming: false,
              ordinal: 999,
            };
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  id: EventId.make("event:oversized-retrieval"),
                  type: "turn-item.updated",
                  threadId: directChildThreadId,
                  occurredAt: yield* DateTime.now,
                  payload: oversizedItem,
                },
              ],
            });
            let recovered = "";
            let textOffset: number | null = 0;
            while (textOffset !== null) {
              const pageCall = yield* invoke("t3_thread_read", {
                threadId: directChildThreadId,
                itemId: oversizedItem.id,
                textOffset,
                maxCharsPerItem: 50_000,
              });
              const page: OrchestratorMcpThreadReadResult = yield* decodeThreadReadResult(
                pageCall.structuredContent,
              ).pipe(Effect.orDie);
              expect(page.items).toHaveLength(1);
              recovered += page.items[0]!.text;
              textOffset = page.items[0]!.nextTextOffset ?? null;
            }
            expect(recovered).toBe(longText);

            const acknowledgedByDirectRead = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.runs.find((run) => run.id === directRead.queuedRun.id)?.status ===
                  "cancelled" &&
                projection.subagents.find((task) => task.id === directRead.task.id)
                  ?.completionDelivery?.state === "acknowledged",
            );
            expect(
              acknowledgedByDirectRead.subagents.find((task) => task.id === directRead.task.id)
                ?.completionDelivery,
            ).toMatchObject({ state: "acknowledged", observedByRunId: parentRun.id });
            yield* SubscriptionRef.set(continuationOffers, []);

            const queueRace = yield* queueAutomaticCompletion(
              "queue-race",
              "Complete before a user queues follow-up work.",
            );
            const queuedUserMessageId = MessageId.make("message:mcp-parent:queue-race:user");
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-parent:queue-race:user"),
              threadId: parentThreadId,
              messageId: queuedUserMessageId,
              text: "🙂".repeat(16001),
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "queue_after_active" },
            });
            const queueRaceQueued = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.runs.some((run) => run.id === queueRace.queuedRun.id) &&
                projection.runs.some(
                  (run) => run.userMessageId === queuedUserMessageId && run.status === "queued",
                ),
            );
            const queuedUserRun = queueRaceQueued.runs.find(
              (run) => run.userMessageId === queuedUserMessageId,
            );
            if (queuedUserRun === undefined) {
              return yield* Effect.die(new Error("Queued user follow-up missing."));
            }
            const queueFirstPage = yield* invoke("t3_queue", { action: "list", limit: 1 });
            expect(queueFirstPage.isError).toBe(false);
            expect(queueFirstPage.structuredContent).toMatchObject({
              items: [{ queuedRunId: queueRace.queuedRun.id }],
              nextCursor: 1,
            });
            const queueDefinition = server.tools.find(({ tool }) => tool.name === "t3_queue");
            const validateQueue = new AjvJsonSchemaValidator().getValidator(
              queueDefinition!.tool.outputSchema! as JsonSchemaType,
            );
            expect(validateQueue(queueFirstPage.structuredContent).valid).toBe(true);
            const missingThreadId = ThreadId.make("00000000-0000-4000-8000-000000000000");
            const missingThreadQueue = yield* invoke("t3_queue", {
              action: "list",
              threadId: missingThreadId,
              limit: 1,
            });
            expect(missingThreadQueue.isError).toBe(true);
            expect(declaredFailure(missingThreadQueue)).toMatchObject({
              _tag: "OrchestratorMcpFailure",
              code: "thread_not_found",
              message:
                "The thread was not found. Thread ids belong to one environment: for a thread on a linked one, find it with `t3_environment_links` and pass its `environmentId` to a tool that takes one.",
            });
            expect(missingThreadQueue.structuredContent).toBeUndefined();
            expect(validateQueue({ items: "invalid", nextCursor: null }).valid).toBe(false);
            const missingThreadRead = yield* invoke("t3_thread_read", {
              threadId: missingThreadId,
            });
            expect(missingThreadRead.isError).toBe(true);
            expect(declaredFailure(missingThreadRead)).toMatchObject({
              _tag: "OrchestratorMcpFailure",
            });
            const queueSecondPage = yield* invoke("t3_queue", {
              action: "list",
              cursor: 1,
              limit: 1,
            });
            expect(queueSecondPage.structuredContent).toEqual({
              items: [{ queuedRunId: queuedUserRun.id, text: "🙂".repeat(1000), truncated: true }],
              nextCursor: null,
            });
            const queueRead = yield* invoke("t3_queue", {
              action: "read",
              queuedRunId: queuedUserRun.id,
            });
            expect(queueRead.structuredContent).toEqual({
              queuedRunId: queuedUserRun.id,
              text: "🙂".repeat(16000),
              truncated: true,
            });
            const missingQueueRead = yield* invoke("t3_queue", {
              action: "read",
              queuedRunId: parentRun.id,
            });
            expect(declaredFailure(missingQueueRead)).toMatchObject({ code: "invalid_request" });
            const queueRaceStatus = yield* invoke("task_status", { taskId: queueRace.task.id });
            expect(queueRaceStatus.isError).toBe(false);
            yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.runs.find((run) => run.id === queueRace.queuedRun.id)?.status ===
                  "cancelled" &&
                projection.runs.find((run) => run.id === queuedUserRun.id)?.status === "queued" &&
                projection.subagents.find((task) => task.id === queueRace.task.id)
                  ?.completionDelivery?.state === "acknowledged",
            );
            yield* orchestrator.dispatch({
              type: "queued-run.cancel",
              commandId: CommandId.make("command:mcp-parent:queue-race:cleanup"),
              threadId: parentThreadId,
              runId: queuedUserRun.id,
            });

            const steerRace = yield* queueAutomaticCompletion(
              "steer-race",
              "Complete before a user steers the parent.",
            );
            const steerMessageId = MessageId.make("message:mcp-parent:steer-race:user");
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-parent:steer-race:user"),
              threadId: parentThreadId,
              messageId: steerMessageId,
              text: "Steer the active parent after receiving the result.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "steer_active", targetRunId: parentRun.id },
            });
            const steerRaceStatus = yield* invoke("task_status", { taskId: steerRace.task.id });
            expect(steerRaceStatus.isError).toBe(false);
            const acknowledgedSteerRace = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.messages.some((message) => message.id === steerMessageId) &&
                projection.runs.find((run) => run.id === parentRun.id)?.status === "running" &&
                projection.runs.find((run) => run.id === steerRace.queuedRun.id)?.status ===
                  "cancelled" &&
                projection.subagents.find((task) => task.id === steerRace.task.id)
                  ?.completionDelivery?.state === "acknowledged",
            );
            expect(
              acknowledgedSteerRace.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion
                ?.delivery,
            ).toBeNull();

            const restartRace = yield* queueAutomaticCompletion(
              "restart-race",
              "Complete before a user restarts the parent.",
            );
            const attemptBeforeRestart = (yield* orchestrator.getThreadProjection(
              parentThreadId,
            )).runs.find((run) => run.id === parentRun.id)?.activeAttemptId;
            const restartMessageId = MessageId.make("message:mcp-parent:restart-race:user");
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-parent:restart-race:user"),
              threadId: parentThreadId,
              messageId: restartMessageId,
              text: "Restart the active parent after receiving the result.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "restart_active", targetRunId: parentRun.id },
            });
            const restartedParent = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) => {
                const run = projection.runs.find((candidate) => candidate.id === parentRun.id);
                return (
                  run?.status === "running" &&
                  run.activeAttemptId !== attemptBeforeRestart &&
                  run.rootNodeId !== null
                );
              },
            );
            const currentParentRun = restartedParent.runs.find((run) => run.id === parentRun.id);
            if (currentParentRun?.rootNodeId === null || currentParentRun === undefined) {
              return yield* Effect.die(new Error("Restarted parent run missing."));
            }
            parentRootNodeId = currentParentRun.rootNodeId;
            expect(currentParentRun.delegatedCompletion?.disposition).toBe("open");
            const restartRaceStatus = yield* invoke("task_status", {
              taskId: restartRace.task.id,
            });
            expect(restartRaceStatus.isError).toBe(false);
            yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.messages.some((message) => message.id === restartMessageId) &&
                projection.runs.find((run) => run.id === restartRace.queuedRun.id)?.status ===
                  "cancelled" &&
                projection.subagents.find((task) => task.id === restartRace.task.id)
                  ?.completionDelivery?.state === "acknowledged" &&
                projection.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion
                  ?.disposition === "open",
            );
            yield* SubscriptionRef.set(continuationOffers, []);

            const capabilitiesTool = server.tools.find(
              ({ tool }) => tool.name === "orchestrator_capabilities",
            );
            expect(capabilitiesTool?.tool.annotations?.readOnlyHint).toBe(true);
            expect(capabilitiesTool?.tool.annotations?.idempotentHint).toBe(true);
            const delegateTool = server.tools.find(({ tool }) => tool.name === "delegate_task");
            expect(delegateTool?.tool.annotations?.destructiveHint).toBe(true);
            expect(delegateTool?.tool.annotations?.openWorldHint).toBe(true);
            const taskStatusTool = server.tools.find(({ tool }) => tool.name === "task_status");
            expect(taskStatusTool?.tool.annotations?.readOnlyHint).toBe(false);
            expect(taskStatusTool?.tool.annotations?.idempotentHint).toBe(true);
            const createThreadsTool = server.tools.find(
              ({ tool }) => tool.name === "create_threads",
            );
            expect(createThreadsTool?.tool.annotations?.destructiveHint).toBe(true);
            const threadListTool = server.tools.find(({ tool }) => tool.name === "t3_thread_list");
            expect(threadListTool?.tool.annotations?.readOnlyHint).toBe(true);
            expect(threadListTool?.tool.annotations?.idempotentHint).toBe(true);
            const threadReadTool = server.tools.find(({ tool }) => tool.name === "t3_thread_read");
            expect(threadReadTool?.tool.annotations?.readOnlyHint).toBe(false);
            expect(threadReadTool?.tool.inputSchema).toMatchObject({ additionalProperties: false });
            const unknownPagingParamError = yield* invoke("t3_thread_read", {
              threadId: parentThreadId,
              cursor: 90,
            }).pipe(Effect.flip);
            expect(unknownPagingParamError.message).toBe(
              "Invalid parameters for tool 't3_thread_read': Unknown argument \"cursor\". Accepted arguments: environmentId, threadId, itemId, textOffset, view, afterPosition, beforePosition, limit, runLimit, maxCharsPerItem.",
            );
            const threadUpdateTool = server.tools.find(
              ({ tool }) => tool.name === "t3_thread_update",
            );
            expect(threadUpdateTool?.tool.annotations?.destructiveHint).toBe(true);
            expect(threadUpdateTool?.tool.annotations?.idempotentHint).toBe(false);
            expect(threadUpdateTool?.tool.inputSchema).toMatchObject({
              type: "object",
              properties: {
                action: expect.any(Object),
                title: expect.any(Object),
                pullRequest: expect.any(Object),
              },
            });
            const deniedThreadUpdate = yield* invokeAs(
              { ...invocation, capabilities: new Set() },
              "t3_thread_update",
              { action: "rename", title: "Denied title" },
            );
            expect(declaredFailure(deniedThreadUpdate)).toMatchObject({
              _tag: "OrchestratorMcpFailure",
              code: "capability_denied",
            });
            const threadSendTool = server.tools.find(({ tool }) => tool.name === "t3_thread_send");
            expect(threadSendTool?.tool.annotations?.destructiveHint).toBe(true);
            const threadWaitTool = server.tools.find(({ tool }) => tool.name === "t3_thread_wait");
            expect(threadWaitTool?.tool.annotations?.readOnlyHint).toBe(true);
            const threadInterruptTool = server.tools.find(
              ({ tool }) => tool.name === "t3_thread_interrupt",
            );
            expect(threadInterruptTool?.tool.annotations?.destructiveHint).toBe(true);

            const capabilities = yield* invoke("orchestrator_capabilities", {});
            expect(capabilities.isError).toBe(false);
            expect(capabilities.structuredContent).toMatchObject({
              inheritedProviderInstanceId: codexInstanceId,
              inheritedModel: codexModel,
              features: {
                appOwnedSubagents: true,
                asyncPolling: true,
                cancellation: true,
                batchThreadCreation: true,
                threadManagement: true,
                incrementalThreadRead: true,
              },
              providers: expect.arrayContaining([
                expect.objectContaining({
                  providerInstanceId: claudeInstanceId,
                  canRunCrossProviderChildTask: true,
                }),
                expect.objectContaining({
                  providerInstanceId: "opencode",
                  canRunChildTask: false,
                }),
                expect.objectContaining({
                  providerInstanceId: codexInstanceId,
                  models: [
                    expect.objectContaining({
                      id: codexModel,
                      options: [
                        expect.objectContaining({
                          id: "reasoning",
                          values: ["low", "medium", "high"],
                        }),
                      ],
                    }),
                  ],
                }),
              ]),
            });

            const scheduleTool = server.tools.find(({ tool }) => tool.name === "schedule_task");
            expect(scheduleTool?.tool.annotations?.destructiveHint).toBe(true);
            const scheduleCall = yield* invoke("schedule_task", {
              prompt: "wake up in this thread and say hello",
              schedule: { type: "interval", everyMs: 60_000 },
              clientRequestId: "schedule-hello-1",
            });
            expect(scheduleCall.isError).toBe(false);
            expect(scheduleCall.structuredContent).toMatchObject({
              boundThreadId: parentThreadId,
              projectId,
              enabled: true,
              schedule: { type: "interval", everyMs: 60_000 },
              title: "wake up in this thread and say hello",
            });
            const scheduledTaskId = (scheduleCall.structuredContent as { scheduledTaskId: string })
              .scheduledTaskId;
            const storedAfterCreate = yield* Ref.get(scheduledStore);
            expect(storedAfterCreate).toHaveLength(1);
            expect(storedAfterCreate[0]).toMatchObject({
              threadId: parentThreadId,
              projectId,
              createdBy: "agent",
              creationSource: "mcp",
              modelSelection: codexSelection,
            });

            const scheduledListCall = yield* invoke("list_scheduled_tasks", {});
            expect(scheduledListCall.isError).toBe(false);
            expect(scheduledListCall.structuredContent).toMatchObject({
              tasks: [{ scheduledTaskId, boundThreadId: parentThreadId }],
            });

            const scheduledUpdateCall = yield* invoke("schedule_task", {
              scheduledTaskId,
              enabled: false,
            });
            expect(scheduledUpdateCall.isError).toBe(false);
            expect(scheduledUpdateCall.structuredContent).toMatchObject({
              scheduledTaskId,
              enabled: false,
            });

            const scheduledDeleteCall = yield* invoke("delete_scheduled_task", { scheduledTaskId });
            expect(scheduledDeleteCall.isError).toBe(false);
            expect(scheduledDeleteCall.structuredContent).toMatchObject({
              scheduledTaskId,
              deleted: true,
            });
            expect(yield* Ref.get(scheduledStore)).toHaveLength(0);

            // OpenCode 1.15 has emitted this exact nested-object-as-JSON-string
            // shape. Decode it at the MCP boundary rather than failing a task
            // the model otherwise specified correctly.
            const serializedScheduleCall = yield* invoke("schedule_task", {
              prompt: "check for new pull requests",
              schedule: '{"type":"interval","everyMs":3600000}',
              clientRequestId: "schedule-opencode-compat-1",
            });
            expect(serializedScheduleCall.isError).toBe(false);
            expect(serializedScheduleCall.structuredContent).toMatchObject({
              schedule: { type: "interval", everyMs: 3_600_000 },
              boundThreadId: parentThreadId,
            });
            const serializedScheduledTaskId = (
              serializedScheduleCall.structuredContent as { scheduledTaskId: string }
            ).scheduledTaskId;
            yield* invoke("delete_scheduled_task", {
              scheduledTaskId: serializedScheduledTaskId,
            });
            expect(yield* Ref.get(scheduledStore)).toHaveLength(0);

            const secretRequests = yield* SecretRequests.SecretRequests;
            const secretFiber = yield* invoke("request_secret", {
              label: "GitHub webhook secret",
              reason: "Signs release webhooks. Enter the same value in GitHub's webhook settings.",
              placeholder: "Paste the webhook secret",
              clientRequestId: "release-webhook-secret",
            }).pipe(Effect.forkChild);
            const asked = yield* waitForProjection(orchestrator, parentThreadId, (projection) =>
              projection.turnItems.some(
                (item) => item.type === "secret_request" && item.secretStatus === "pending",
              ),
            );
            const card = asked.turnItems.find((item) => item.type === "secret_request");
            if (card?.type !== "secret_request") {
              return yield* Effect.die(new Error("Secret request card missing."));
            }
            expect(card).toMatchObject({
              label: "GitHub webhook secret",
              placeholder: "Paste the webhook secret",
            });
            yield* orchestrator.dispatch({
              type: "secret_request.record",
              commandId: CommandId.make("command:test:secret-request-replay"),
              threadId: parentThreadId,
              runId: card.runId!,
              nodeId: card.nodeId!,
              turnItemId: card.id,
              label: "Something else",
              reason: "A different reason.",
              secretStatus: "pending",
            });
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).turnItems.find(
                (item) => item.id === card.id,
              ),
            ).toMatchObject({ label: "GitHub webhook secret", runId: card.runId });
            expect(
              (yield* orchestrator.getThreadShell(parentThreadId))?.pendingRuntimeRequest,
            ).toMatchObject({ kind: "user_input" });
            expect(threadShellFromProjection(asked).pendingRuntimeRequest).toMatchObject({
              kind: "user_input",
            });
            yield* secretRequests.answer({
              threadId: parentThreadId,
              turnItemId: card.id,
              answer: { type: "save", secret: "github-webhook-secret" },
            });
            const secretCall = yield* Fiber.join(secretFiber);
            expect(secretCall.isError).toBe(false);
            const secretResult = secretCall.structuredContent as {
              status: string;
              secretRef?: string;
            };
            expect(secretResult.status).toBe("saved");
            expect(
              (yield* orchestrator.getThreadShell(parentThreadId))?.pendingRuntimeRequest ?? null,
            ).toBeNull();
            expect(secretResult.secretRef).toMatch(/^secret-ref:[0-9a-f]{32}$/);
            const received = [
              ...secretCall.content.map((part) => ("text" in part ? part.text : "")),
              ...Object.values(secretResult),
            ];
            expect(received.some((value) => value.includes("github-webhook-secret"))).toBe(false);

            const retried = yield* invoke("request_secret", {
              label: "GitHub webhook secret",
              reason: "Signs release webhooks. Enter the same value in GitHub's webhook settings.",
              clientRequestId: "release-webhook-secret",
            });
            expect(retried.structuredContent).toEqual(secretResult);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).turnItems.filter(
                (item) => item.type === "secret_request",
              ),
            ).toHaveLength(1);

            expect(
              yield* secretRequests.consume({
                ref: secretResult.secretRef as never,
                projectId,
              }),
            ).toBe("github-webhook-secret");
            const reused = yield* secretRequests
              .consume({ ref: secretResult.secretRef as never, projectId })
              .pipe(Effect.flip);
            expect(reused.message).toContain("already used");

            const delegatedCall = yield* invoke("delegate_task", {
              task: delegatedPrompt,
              target: {
                providerInstanceId: claudeInstanceId,
                model: claudeModel,
              },
              mode: "wait",
              timeoutMs: 10_000,
              clientRequestId: "delegate-claude-1",
            });
            expect(delegatedCall.isError).toBe(false);
            const delegated = yield* decodeDelegateTaskResult(delegatedCall.structuredContent).pipe(
              Effect.orDie,
            );
            const delegatedSource = yield* orchestrator.getThreadProjection(
              delegated.childThreadId,
            );
            expect(delegatedSource.messages[0]).toMatchObject({
              senderThreadId: parentThreadId,
            });
            expect(
              delegatedSource.turnItems.find((item) => item.type === "user_message"),
            ).toMatchObject({
              senderThreadId: parentThreadId,
            });
            expect(delegated.status).toBe("completed");
            expect(delegated.summary).toBe(delegatedResult);
            expect(delegated.providerInstanceId).toBe(claudeInstanceId);

            // An external active-parent binding must remain a root binding at
            // canonical dispatch, after service/provider resolution has awaited.
            // This real task node belongs to the same active run but is not its root.
            const beforeWrongRoot = yield* orchestrator.getThreadProjection(parentThreadId);
            const wrongRoot = yield* orchestrator
              .dispatch({
                type: "delegated_task.request",
                createdBy: "agent",
                creationSource: "mcp",
                commandId: CommandId.make("command:mcp-parent:reject-non-root"),
                parentThreadId,
                parentRunId: parentRun.id,
                parentNodeId: delegated.taskId,
                task: delegatedPrompt,
                modelSelection: claudeSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                completionWake: "always",
              })
              .pipe(Effect.exit);
            expect(Exit.isFailure(wrongRoot)).toBe(true);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
            ).toHaveLength(beforeWrongRoot.subagents.length);

            const completedParent = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.subagents.some(
                  (task) =>
                    task.id === delegated.taskId &&
                    task.status === "completed" &&
                    task.result === delegatedResult,
                ) &&
                projection.contextTransfers.some(
                  (transfer) =>
                    transfer.type === "subagent_result" &&
                    transfer.sourceThreadId === delegated.childThreadId,
                ),
            );
            const completedTask = completedParent.subagents.find(
              (task) => task.id === delegated.taskId,
            );
            expect(completedTask).toMatchObject({
              origin: "app_owned",
              createdBy: "agent",
              childThreadId: delegated.childThreadId,
              status: "completed",
              result: delegatedResult,
            });
            const child = yield* orchestrator.getThreadProjection(delegated.childThreadId);
            expect(child.thread.lineage).toEqual({
              parentThreadId,
              relationshipToParent: "subagent",
              rootThreadId: parentThreadId,
            });
            expect(child.thread).toMatchObject({
              createdBy: "agent",
              creationSource: "mcp",
            });
            expect(child.thread.modelSelection).toEqual(claudeSelection);
            expect(
              child.messages
                .filter((message) => message.role === "user")
                .map((message) => message.text),
            ).toEqual([delegatedPrompt]);
            expect(
              child.contextTransfers.some(
                (transfer) =>
                  transfer.type === "subagent_spawn" && transfer.sourceThreadId === parentThreadId,
              ),
            ).toBe(true);
            const capturedAfterDelegate = yield* Ref.get(capturedTurns);
            expect(
              capturedAfterDelegate.filter((turn) => turn.threadId === delegated.childThreadId),
            ).toEqual([
              {
                instanceId: claudeInstanceId,
                threadId: delegated.childThreadId,
                text: delegatedProviderPrompt(delegatedPrompt),
              },
            ]);
            expect(
              capturedAfterDelegate.some(
                (turn) =>
                  turn.threadId === delegated.childThreadId && turn.text.includes(parentPrompt),
              ),
            ).toBe(false);

            const delegatedStatusCall = yield* invoke("task_status", {
              taskId: delegated.taskId,
            });
            const delegatedStatus = yield* decodeDelegateTaskResult(
              delegatedStatusCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(delegatedStatus).toMatchObject({
              childRunId: delegated.childRunId,
              status: "completed",
              hasPendingChildRuns: false,
              latestTerminalRunId: delegated.childRunId,
              latestTerminalStatus: "completed",
              latestTerminalSummary: null,
            });
            expect(delegatedStatus.resultContextTransferId).not.toBeNull();
            expect(delegatedStatus.latestTerminalResultContextTransferId).toBeNull();

            yield* expectOffersToStay(parentThreadId, parentRun.id, []);

            const childFollowupCall = yield* invoke("t3_thread_send", {
              threadId: delegated.childThreadId,
              message: followupPrompt,
              clientRequestId: "delegated-child-followup-1",
            });
            const childFollowup = yield* decodeThreadSendResult(
              childFollowupCall.structuredContent,
            ).pipe(Effect.orDie);
            const completedFollowupTaskId = childFollowup.taskId;
            if (completedFollowupTaskId === undefined) {
              return yield* Effect.die(new Error("Completed follow-up task missing."));
            }
            yield* waitForProjection(orchestrator, delegated.childThreadId, (projection) =>
              projection.runs.some(
                (run) => run.id === childFollowup.runId && run.status === "running",
              ),
            );
            yield* Deferred.succeed(followupGate, undefined);
            const childFollowupWaitCall = yield* invoke("t3_thread_wait", {
              threadId: delegated.childThreadId,
              runId: childFollowup.runId,
              timeoutMs: 10_000,
            });
            const childFollowupWait = yield* decodeThreadWaitResult(
              childFollowupWaitCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(childFollowupWait).toMatchObject({
              runId: childFollowup.runId,
              status: "completed",
              timedOut: false,
            });
            const delegatedStatusAfterFollowupCall = yield* invoke("task_status", {
              taskId: delegated.taskId,
            });
            const delegatedStatusAfterFollowup = yield* decodeDelegateTaskResult(
              delegatedStatusAfterFollowupCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(delegatedStatusAfterFollowup).toMatchObject({
              childRunId: delegated.childRunId,
              status: "completed",
              summary: delegatedResult,
              hasPendingChildRuns: false,
              latestTerminalRunId: childFollowup.runId,
              latestTerminalStatus: "completed",
            });
            expect(delegatedStatusAfterFollowup.latestTerminalSummary).not.toBeNull();

            // Reserve the first completion before starting the second attempt. A persisted
            // child run result does not imply the parent reservation has already committed.
            const firstFollowupParent = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.subagents.find((task) => task.id === completedFollowupTaskId)
                  ?.completionDelivery?.state === "claimed",
            );
            const firstFollowupDelivery = firstFollowupParent.runs.find(
              (run) => run.id === parentRun.id,
            )?.delegatedCompletion?.delivery;
            if (firstFollowupDelivery == null) {
              return yield* Effect.die(new Error("Initial follow-up reservation missing."));
            }
            expect(firstFollowupDelivery.taskIds).toEqual([completedFollowupTaskId]);
            yield* waitForContinuationOffers(parentThreadId, parentRun.id, [firstFollowupDelivery]);

            const activeChildFollowupCall = yield* invoke("t3_thread_send", {
              threadId: delegated.childThreadId,
              message: cancellationPrompt,
              clientRequestId: "delegated-child-active-followup-1",
            });
            const activeChildFollowup = yield* decodeThreadSendResult(
              activeChildFollowupCall.structuredContent,
            ).pipe(Effect.orDie);
            const interruptedFollowupTaskId = activeChildFollowup.taskId;
            if (interruptedFollowupTaskId === undefined) {
              return yield* Effect.die(new Error("Active follow-up task missing."));
            }
            yield* waitForProjection(orchestrator, delegated.childThreadId, (projection) =>
              projection.runs.some(
                (run) => run.id === activeChildFollowup.runId && run.status === "running",
              ),
            );
            const delegatedStatusDuringFollowupCall = yield* invoke("task_status", {
              taskId: delegated.taskId,
            });
            const delegatedStatusDuringFollowup = yield* decodeDelegateTaskResult(
              delegatedStatusDuringFollowupCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(delegatedStatusDuringFollowup).toMatchObject({
              childRunId: delegated.childRunId,
              status: "completed",
              summary: delegatedResult,
              hasPendingChildRuns: true,
              latestTerminalRunId: childFollowup.runId,
              latestTerminalStatus: "completed",
            });
            const activeChildProjection = yield* orchestrator.getThreadProjection(
              delegated.childThreadId,
            );
            const legacyChildProjection = {
              ...activeChildProjection,
              contextTransfers: activeChildProjection.contextTransfers.filter(
                (transfer) => transfer.type !== "subagent_spawn",
              ),
            };
            const legacyDelegatedRun = delegatedTaskRun(legacyChildProjection, completedTask!);
            expect(legacyDelegatedRun?.id).toBe(delegated.childRunId);
            expect(hasPendingChildRuns(legacyChildProjection, legacyDelegatedRun)).toBe(true);
            expect(
              hasPendingChildRuns(
                {
                  ...legacyChildProjection,
                  runs: legacyChildProjection.runs.map((run) =>
                    run.id === activeChildFollowup.runId ? { ...run, status: "queued" } : run,
                  ),
                },
                legacyDelegatedRun,
              ),
            ).toBe(true);
            expect(
              hasPendingChildRuns(
                {
                  ...legacyChildProjection,
                  runs: legacyChildProjection.runs.map((run) =>
                    run.id === activeChildFollowup.runId
                      ? { ...run, status: "queued", queueHeld: true }
                      : run,
                  ),
                },
                legacyDelegatedRun,
              ),
            ).toBe(false);
            const heldFollowupCall = yield* invoke("t3_thread_send", {
              threadId: delegated.childThreadId,
              message: "This queued follow-up must remain stopped until resumed.",
              mode: "queue",
              clientRequestId: "delegated-child-held-followup",
            });
            const heldFollowup = yield* decodeThreadSendResult(
              heldFollowupCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(heldFollowup.taskId).toBeDefined();
            const completedTaskCancelCall = yield* invoke("task_cancel", {
              taskId: delegated.taskId,
              reason: "Stop the child's later work too.",
              clientRequestId: "cancel-completed-delegated-task-1",
            });
            const completedTaskCancel = yield* decodeTaskCancelResult(
              completedTaskCancelCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(completedTaskCancel).toEqual({
              taskId: delegated.taskId,
              status: "completed",
            });
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === delegated.taskId,
              ),
            ).toMatchObject({
              result: delegatedResult,
              completionDelivery: { state: "disposed" },
            });
            yield* waitForProjection(orchestrator, delegated.childThreadId, (projection) =>
              projection.runs.some(
                (run) => run.id === activeChildFollowup.runId && run.status === "interrupted",
              ),
            );
            const delegatedStatusAfterCancelCall = yield* invoke("task_status", {
              taskId: delegated.taskId,
            });
            const delegatedStatusAfterCancel = yield* decodeDelegateTaskResult(
              delegatedStatusAfterCancelCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(delegatedStatusAfterCancel).toMatchObject({
              childRunId: delegated.childRunId,
              status: "completed",
              summary: delegatedResult,
              hasPendingChildRuns: false,
              latestTerminalRunId: activeChildFollowup.runId,
              latestTerminalStatus: "interrupted",
            });

            yield* waitForProjection(orchestrator, parentThreadId, (projection) =>
              projection.subagents.some(
                (task) => task.id === heldFollowup.taskId && task.status === "idle",
              ),
            );
            expect(
              (yield* orchestrator.getThreadProjection(delegated.childThreadId)).runs.find(
                (run) => run.id === heldFollowup.runId,
              ),
            ).toMatchObject({ status: "queued", queueHeld: true, startedAt: null });
            const cancelHeldCall = yield* invoke("task_cancel", {
              taskId: heldFollowup.taskId,
              clientRequestId: "cancel-held-delegated-followup",
            });
            expect(
              (yield* decodeTaskCancelResult(cancelHeldCall.structuredContent).pipe(Effect.orDie))
                .status,
            ).toBe("cancel_requested");
            yield* waitForProjection(orchestrator, parentThreadId, (projection) =>
              projection.subagents.some(
                (task) => task.id === heldFollowup.taskId && task.status === "cancelled",
              ),
            );
            expect(
              (yield* orchestrator.getThreadProjection(delegated.childThreadId)).runs.find(
                (run) => run.id === heldFollowup.runId,
              ),
            ).toMatchObject({ status: "cancelled", startedAt: null });

            // Stopping the original task interrupts the running follow-up, which is independently
            // deliverable. The separately cancelled, never-started follow-up must not join it.
            const followupParent = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) => {
                const interruptedTask = projection.subagents.find(
                  (task) => task.id === interruptedFollowupTaskId,
                );
                return (
                  interruptedTask?.status === "interrupted" &&
                  interruptedTask.completionDelivery?.state === "claimed"
                );
              },
            );
            const followupDelivery = followupParent.runs.find((run) => run.id === parentRun.id)
              ?.delegatedCompletion?.delivery;
            expect(followupDelivery).toEqual({
              ...firstFollowupDelivery,
              taskIds: [completedFollowupTaskId, interruptedFollowupTaskId],
            });
            yield* expectOffersToStay(parentThreadId, parentRun.id, [firstFollowupDelivery]);
            yield* invoke("task_status", { taskId: completedFollowupTaskId });
            yield* invoke("task_status", { taskId: interruptedFollowupTaskId });
            yield* SubscriptionRef.set(continuationOffers, []);

            // A send into a child run the server started has no task to join.
            // It gets its own task only when it starts a new attempt; a steer
            // into the running attempt leaves no run that could settle one.
            const childSteerText = "Include the parent's latest guidance before finishing.";
            const steerIntoUntaskedChildRun = (
              target: { readonly providerInstanceId: ProviderInstanceId; readonly model: string },
              name: string,
            ) =>
              Effect.gen(function* () {
                const delegateCall = yield* invoke("delegate_task", {
                  task: "Inspect the steering boundary and return the result.",
                  target,
                  mode: "wait",
                  timeoutMs: 10_000,
                  clientRequestId: `${name}-delegate`,
                });
                const child = yield* decodeDelegateTaskResult(delegateCall.structuredContent).pipe(
                  Effect.orDie,
                );
                expect(child.status).toBe("completed");
                const messageId = MessageId.make(`message:mcp-child:${name}`);
                yield* orchestrator.dispatch({
                  type: "message.dispatch",
                  createdBy: "agent",
                  creationSource: "server",
                  commandId: CommandId.make(`command:mcp-child:${name}`),
                  threadId: child.childThreadId,
                  messageId,
                  text: cancellationPrompt,
                  attachments: [],
                  modelSelection: { instanceId: target.providerInstanceId, model: target.model },
                  dispatchMode: { type: "start_immediately" },
                });
                const running = yield* waitForProjection(
                  orchestrator,
                  child.childThreadId,
                  (projection) => {
                    const run = projection.runs.find((row) => row.userMessageId === messageId);
                    return (
                      run?.status === "running" &&
                      projection.providerTurns.some(
                        (turn) => turn.nodeId === run.rootNodeId && turn.status === "running",
                      )
                    );
                  },
                );
                const run = running.runs.find((row) => row.userMessageId === messageId)!;
                expect(run.delegatedTaskId).toBeUndefined();
                const sendCall = yield* invoke("t3_thread_send", {
                  threadId: child.childThreadId,
                  message: childSteerText,
                  mode: "steer",
                  clientRequestId: `${name}-steer`,
                });
                const sent = yield* decodeThreadSendResult(sendCall.structuredContent).pipe(
                  Effect.orDie,
                );
                expect(sent.runId).toBe(run.id);
                expect(["accepted", "steered"]).toContain(sent.delivery);
                const outbox = yield* EffectOutbox.EffectOutboxV2;
                const effects = yield* outbox.listByCommandId(
                  CommandId.make(
                    `command:mcp:${encodeURIComponent(invocation.requestNamespace)}:thread-send:${name}-steer`,
                  ),
                );
                const steering = effects.find(
                  (effect) =>
                    effect.request.type === "provider-turn.steer" ||
                    effect.request.type === "steering-delivery.settle" ||
                    effect.request.type === "provider-turn.restart",
                );
                if (steering === undefined)
                  return yield* Effect.die("Missing actual steering delivery effect");
                yield* outbox.awaitSettled(steering.id);
                const confirmed = yield* invoke("t3_thread_send", {
                  threadId: child.childThreadId,
                  message: childSteerText,
                  mode: "steer",
                  clientRequestId: `${name}-steer`,
                });
                expect(confirmed.structuredContent).toMatchObject({
                  runId: run.id,
                  messageId: sent.messageId,
                  delivery:
                    steering.request.type === "provider-turn.restart" ? "accepted" : "steered",
                });
                return { child, sent };
              });
            const waitForChildRun = (
              childThreadId: ThreadId,
              runId: string,
              status: "completed" | "interrupted",
            ) =>
              waitForProjection(orchestrator, childThreadId, (projection) =>
                projection.runs.some((run) => run.id === runId && run.status === status),
              );

            // Claude steers into the running turn, which then ends.
            const steerReceived = yield* Deferred.make<void>();
            steerReceivedGates.set(childSteerText, steerReceived);
            const steeredSend = yield* steerIntoUntaskedChildRun(
              { providerInstanceId: claudeInstanceId, model: claudeModel },
              "steer-untasked-run",
            );
            // A steer that misses the turn is sent again as its own run, so
            // end the turn only once the steer reached it.
            yield* Deferred.await(steerReceived);
            steerReceivedGates.delete(childSteerText);
            yield* invoke("t3_thread_interrupt", {
              threadId: steeredSend.child.childThreadId,
              runId: steeredSend.sent.runId,
              clientRequestId: "steer-untasked-run-interrupt",
            });
            yield* waitForChildRun(
              steeredSend.child.childThreadId,
              steeredSend.sent.runId,
              "interrupted",
            );
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.filter(
                (task) =>
                  task.origin === "app_owned" &&
                  task.childThreadId === steeredSend.child.childThreadId &&
                  task.status === "running",
              ),
            ).toEqual([]);
            expect(steeredSend.sent.taskId).toBeUndefined();

            // This Codex session has active steering off, so the send restarts the
            // turn as a new attempt that owns the follow-up task and settles it.
            const restarted = yield* steerIntoUntaskedChildRun(
              { providerInstanceId: codexInstanceId, model: codexModel },
              "restart-untasked-run",
            );
            const restartedTaskId = restarted.sent.taskId;
            expect(restartedTaskId).toBeDefined();
            yield* waitForChildRun(
              restarted.child.childThreadId,
              restarted.sent.runId,
              "completed",
            );
            yield* waitForProjection(orchestrator, parentThreadId, (projection) =>
              projection.subagents.some(
                (task) => task.id === restartedTaskId && task.status === "completed",
              ),
            );
            expect(
              (yield* orchestrator.getThreadProjection(restarted.child.childThreadId)).runs.find(
                (run) => run.id === restarted.sent.runId,
              )?.delegatedTaskId,
            ).toBe(restartedTaskId);
            yield* invoke("task_status", { taskId: steeredSend.child.taskId });
            yield* invoke("task_status", { taskId: restarted.child.taskId });
            yield* invoke("task_status", { taskId: restartedTaskId });
            yield* SubscriptionRef.set(continuationOffers, []);

            const repeatedDelegatedCall = yield* invoke("delegate_task", {
              task: delegatedPrompt,
              target: {
                providerInstanceId: claudeInstanceId,
                model: claudeModel,
              },
              mode: "async",
              clientRequestId: "delegate-claude-1",
            });
            const repeatedDelegated = yield* decodeDelegateTaskResult(
              repeatedDelegatedCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(repeatedDelegated.taskId).toBe(delegated.taskId);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.filter(
                (task) => task.id === delegated.taskId,
              ),
            ).toHaveLength(1);

            const rejectedOptionsCall = yield* invoke("delegate_task", {
              task: cancellationPrompt,
              target: {
                providerInstanceId: codexInstanceId,
                model: codexModel,
                options: { reasoning: "extreme" },
              },
              mode: "async",
              clientRequestId: "delegate-rejected-options-1",
            });
            expect(declaredFailure(rejectedOptionsCall)).toMatchObject({
              _tag: "OrchestratorMcpFailure",
              code: "invalid_request",
              message: expect.stringContaining("rejected options"),
            });

            const duplicateOptionsCall = yield* invoke("delegate_task", {
              task: cancellationPrompt,
              target: {
                providerInstanceId: codexInstanceId,
                model: codexModel,
                options: [
                  { id: "reasoning", value: "low" },
                  { id: "reasoning", value: "high" },
                ],
              },
              mode: "async",
              clientRequestId: "delegate-duplicate-options-1",
            });
            expect(declaredFailure(duplicateOptionsCall)).toMatchObject({
              _tag: "OrchestratorMcpFailure",
              code: "invalid_request",
              message: expect.stringContaining("more than once"),
            });

            const cancellableCall = yield* invoke("delegate_task", {
              task: cancellationPrompt,
              target: {
                providerInstanceId: codexInstanceId,
                model: codexModel,
                options: { reasoning: "low" },
              },
              mode: "async",
              clientRequestId: "delegate-cancel-1",
            });
            const cancellable = yield* decodeDelegateTaskResult(
              cancellableCall.structuredContent,
            ).pipe(Effect.orDie);
            yield* waitForProjection(
              orchestrator,
              cancellable.childThreadId,
              (projection) =>
                projection.runs.some(
                  (run) => run.id === cancellable.childRunId && run.status === "running",
                ) && projection.providerTurns.some((turn) => turn.status === "running"),
            );
            const statusWhileOriginalRunningCall = yield* invoke("task_status", {
              taskId: cancellable.taskId,
            });
            const statusWhileOriginalRunning = yield* decodeDelegateTaskResult(
              statusWhileOriginalRunningCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(statusWhileOriginalRunning).toMatchObject({
              childRunId: cancellable.childRunId,
              status: "running",
              hasPendingChildRuns: false,
              latestTerminalRunId: null,
              latestTerminalStatus: null,
            });
            const optionedChild = yield* orchestrator.getThreadProjection(
              cancellable.childThreadId,
            );
            expect(optionedChild.thread.modelSelection).toEqual({
              instanceId: codexInstanceId,
              model: codexModel,
              options: [{ id: "reasoning", value: "low" }],
            });
            // A real running provider fixture remains steerable under the
            // existing native/restart capability decision, to exactly this run.
            const activeParentTask = (yield* orchestrator.getThreadProjection(
              parentThreadId,
            )).subagents.find((candidate) => candidate.id === cancellable.taskId);
            if (activeParentTask?.runId == null || cancellable.childRunId === null)
              return yield* Effect.die("Missing active targeted-steer binding");
            const externalActiveScope: McpInvocationContext.McpInvocationScope = {
              ...invocation,
              requestNamespace: "client:active-targeted-steer",
              thread: undefined,
              client: {
                sessionId: "active-targeted-steer",
                label: "Jarvis fixture",
                access: "full-access",
              },
            };
            const activeSteer = yield* invokeAs(externalActiveScope, "external_task_steer", {
              environmentId: invocation.environmentId,
              projectId,
              parentThreadId,
              parentRunId: activeParentTask.runId,
              parentRootNodeId: activeParentTask.parentNodeId,
              taskId: cancellable.taskId,
              childRunId: cancellable.childRunId,
              clientRequestId: "active-exact-run",
              message: cancellationPrompt,
            });
            expect(activeSteer.isError).not.toBe(true);
            expect(activeSteer.structuredContent).toMatchObject({
              runId: cancellable.childRunId,
              delivery: "accepted",
            });
            const afterActiveSteer = yield* orchestrator.getThreadProjection(
              cancellable.childThreadId,
            );
            expect(afterActiveSteer.runs).toHaveLength(optionedChild.runs.length);
            expect(
              afterActiveSteer.messages.filter(
                (message) =>
                  message.runId === cancellable.childRunId && message.text === cancellationPrompt,
              ),
            ).toHaveLength(2);
            const cancelCall = yield* invoke("task_cancel", {
              taskId: cancellable.taskId,
              reason: "Parent no longer needs this work.",
              clientRequestId: "cancel-1",
            });
            const cancelResult = yield* decodeTaskCancelResult(cancelCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(cancelResult.status).toBe("cancel_requested");
            yield* waitForProjection(orchestrator, cancellable.childThreadId, (projection) =>
              projection.runs.some((run) => run.status === "interrupted"),
            );
            const cancelledStatusCall = yield* invoke("task_status", {
              taskId: cancellable.taskId,
            });
            const cancelledStatus = yield* decodeDelegateTaskResult(
              cancelledStatusCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(cancelledStatus.status).toBe("interrupted");

            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === cancellable.taskId,
              )?.completionDelivery,
            ).toMatchObject({ state: "disposed" });
            yield* expectOffersToStay(parentThreadId, parentRun.id, []);

            const createInput = {
              clientRequestId: "create-thread-batch-1",
              threads: [
                {
                  title: "Inherited empty thread",
                },
                {
                  title: "Claude ordinary thread",
                  prompt: createdThreadPrompt,
                  target: {
                    driverKind: "claudeAgent",
                  },
                },
              ],
            };
            const createCall = yield* invoke("create_threads", createInput);
            expect(createCall.isError).toBe(false);
            const created = yield* decodeCreateThreadsResult(createCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(created.threads).toHaveLength(2);
            const emptyThread = created.threads[0]!;
            const promptedThread = created.threads[1]!;
            expect(emptyThread).toMatchObject({
              status: "idle",
              createdBy: "agent",
              creationSource: "mcp",
              providerInstanceId: codexInstanceId,
              model: codexModel,
            });
            expect(promptedThread).toMatchObject({
              createdBy: "agent",
              creationSource: "mcp",
              providerInstanceId: claudeInstanceId,
              model: claudeModel,
            });
            const createdSource = yield* orchestrator.getThreadProjection(promptedThread.threadId);
            expect(createdSource.messages[0]).toMatchObject({
              senderThreadId: parentThreadId,
            });
            expect(
              createdSource.turnItems.find((item) => item.type === "user_message"),
            ).toMatchObject({
              senderThreadId: parentThreadId,
            });
            const emptyProjection = yield* orchestrator.getThreadProjection(emptyThread.threadId);
            expect(emptyProjection.thread.lineage).toEqual({
              parentThreadId: null,
              relationshipToParent: null,
              rootThreadId: emptyThread.threadId,
            });
            expect(emptyProjection.thread).toMatchObject({
              createdBy: "agent",
              creationSource: "mcp",
            });
            expect(emptyProjection.thread.forkedFrom).toBeNull();
            expect(emptyProjection.runs).toEqual([]);

            const defaultRenameCall = yield* invoke("t3_thread_update", {
              action: "rename",
              title: "MCP parent metadata",
              clientRequestId: "metadata-default-thread-1",
            });
            const defaultRenamed = yield* decodeThreadUpdateResult(
              defaultRenameCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(defaultRenamed).toMatchObject({
              threadId: parentThreadId,
              action: "rename",
              title: "MCP parent metadata",
            });

            const renameCall = yield* invoke("t3_thread_update", {
              threadId: emptyThread.threadId,
              action: "rename",
              title: "Metadata-managed thread",
              clientRequestId: "metadata-rename-1",
            });
            const renamed = yield* decodeThreadUpdateResult(renameCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(renamed).toMatchObject({
              threadId: emptyThread.threadId,
              action: "rename",
              title: "Metadata-managed thread",
              linkedPullRequest: null,
            });
            const repeatedRenameCall = yield* invoke("t3_thread_update", {
              threadId: emptyThread.threadId,
              action: "rename",
              title: "Metadata-managed thread",
              clientRequestId: "metadata-rename-1",
            });
            const repeatedRename = yield* decodeThreadUpdateResult(
              repeatedRenameCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(repeatedRename.commandId).toBe(renamed.commandId);
            expect(repeatedRename.sequence).toBe(renamed.sequence);

            const linkedCall = yield* invoke("t3_thread_update", {
              threadId: emptyThread.threadId,
              action: "link_pull_request",
              pullRequest: {
                repository: "pingdotgg/t3code",
                number: 8689,
                url: "https://github.com/pingdotgg/t3code/pull/8689",
              },
              clientRequestId: "metadata-link-1",
            });
            const linked = yield* decodeThreadUpdateResult(linkedCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(linked.linkedPullRequest).toEqual({
              projectId,
              repository: "pingdotgg/t3code",
              number: 8689,
              url: "https://github.com/pingdotgg/t3code/pull/8689",
            });
            const metadataReadCall = yield* invoke("t3_thread_read", {
              threadId: emptyThread.threadId,
            });
            const metadataRead = yield* decodeThreadReadResult(
              metadataReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(metadataRead.thread).toMatchObject({
              title: "Metadata-managed thread",
              linkedPullRequest: linked.linkedPullRequest,
            });
            const metadataListCall = yield* invoke("t3_thread_list", { limit: 100 });
            const metadataList = yield* decodeThreadListResult(
              metadataListCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(
              metadataList.threads.find((thread) => thread.threadId === emptyThread.threadId),
            ).toMatchObject({
              title: "Metadata-managed thread",
              linkedPullRequest: linked.linkedPullRequest,
              settled: false,
              settledAt: null,
            });
            expect(metadataRead.thread).toMatchObject({ settled: false, settledAt: null });

            yield* orchestrator.dispatch({
              type: "thread.settle",
              commandId: CommandId.make("command:mcp-empty:settle"),
              threadId: emptyThread.threadId,
              settledAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
            });
            const settledReadCall = yield* invoke("t3_thread_read", {
              threadId: emptyThread.threadId,
            });
            const settledRead = yield* decodeThreadReadResult(
              settledReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(settledRead.thread).toMatchObject({
              settled: true,
              settledAt: "2026-01-01T00:00:00.000Z",
            });
            const settledListCall = yield* invoke("t3_thread_list", { settled: true, limit: 100 });
            const settledList = yield* decodeThreadListResult(
              settledListCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(settledList.threads.map((thread) => thread.threadId)).toEqual([
              emptyThread.threadId,
            ]);
            expect(settledList.threads[0]).toMatchObject({
              settled: true,
              settledAt: "2026-01-01T00:00:00.000Z",
            });
            const activeListCall = yield* invoke("t3_thread_list", { settled: false, limit: 100 });
            const activeList = yield* decodeThreadListResult(activeListCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(
              activeList.threads.some((thread) => thread.threadId === emptyThread.threadId),
            ).toBe(false);
            yield* orchestrator.dispatch({
              type: "thread.unsettle",
              commandId: CommandId.make("command:mcp-empty:unsettle"),
              threadId: emptyThread.threadId,
              reason: "user",
            });

            expect(metadataRead.thread).toMatchObject({ snoozed: false, snoozedUntil: null });
            yield* orchestrator.dispatch({
              type: "thread.snooze",
              commandId: CommandId.make("command:mcp-empty:snooze"),
              threadId: emptyThread.threadId,
              snoozedUntil: "2099-01-01T00:00:00.000Z",
            });
            const snoozedListCall = yield* invoke("t3_thread_list", { snoozed: true, limit: 100 });
            const snoozedList = yield* decodeThreadListResult(
              snoozedListCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(snoozedList.threads.map((thread) => thread.threadId)).toEqual([
              emptyThread.threadId,
            ]);
            expect(snoozedList.threads[0]).toMatchObject({
              snoozed: true,
              snoozedUntil: "2099-01-01T00:00:00.000Z",
            });
            const snoozedReadCall = yield* invoke("t3_thread_read", {
              threadId: emptyThread.threadId,
            });
            const snoozedRead = yield* decodeThreadReadResult(
              snoozedReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(snoozedRead.thread).toMatchObject({
              snoozed: true,
              snoozedUntil: "2099-01-01T00:00:00.000Z",
            });
            yield* orchestrator.dispatch({
              type: "thread.unsnooze",
              commandId: CommandId.make("command:mcp-empty:unsnooze"),
              threadId: emptyThread.threadId,
              reason: "user",
            });

            const unlinkedCall = yield* invoke("t3_thread_update", {
              threadId: emptyThread.threadId,
              action: "unlink_pull_request",
              clientRequestId: "metadata-unlink-1",
            });
            const unlinked = yield* decodeThreadUpdateResult(unlinkedCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(unlinked.linkedPullRequest).toBeNull();

            // Links added through thread.pull-request.link leave linkedPullRequest unchanged.
            yield* orchestrator.dispatch({
              type: "thread.pull-request.link",
              commandId: CommandId.make("command:mcp-empty:link-other-repository"),
              threadId: emptyThread.threadId,
              host: "github.com",
              repository: "octo/other-repo",
              number: 42,
              url: "https://github.com/octo/other-repo/pull/42",
              source: "agent",
            });
            yield* orchestrator.dispatch({
              type: "thread.pull-request.link",
              commandId: CommandId.make("command:mcp-empty:link-dismissed"),
              threadId: emptyThread.threadId,
              host: "github.com",
              repository: "octo/other-repo",
              number: 43,
              url: "https://github.com/octo/other-repo/pull/43",
              source: "stack-dismissed",
            });
            const otherRepositoryLink = {
              host: "github.com",
              repository: "octo/other-repo",
              number: 42,
              url: "https://github.com/octo/other-repo/pull/42",
              source: "agent",
              state: null,
            };
            const otherRepositoryReadCall = yield* invoke("t3_thread_read", {
              threadId: emptyThread.threadId,
            });
            const otherRepositoryRead = yield* decodeThreadReadResult(
              otherRepositoryReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(otherRepositoryRead.thread).toMatchObject({
              linkedPullRequest: null,
              pullRequests: [otherRepositoryLink],
            });
            const otherRepositoryListCall = yield* invoke("t3_thread_list", { limit: 100 });
            const otherRepositoryList = yield* decodeThreadListResult(
              otherRepositoryListCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(
              otherRepositoryList.threads.find(
                (thread) => thread.threadId === emptyThread.threadId,
              ),
            ).toMatchObject({ linkedPullRequest: null, pullRequests: [otherRepositoryLink] });
            expect(
              otherRepositoryList.threads.find((thread) => thread.threadId === parentThreadId),
            ).toMatchObject({ pullRequests: [] });

            const regenerateCall = yield* invoke("t3_thread_update", {
              threadId: emptyThread.threadId,
              action: "regenerate_title",
              clientRequestId: "metadata-regenerate-title-1",
            });
            const regenerating = yield* decodeThreadUpdateResult(
              regenerateCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(regenerating).toMatchObject({
              threadId: emptyThread.threadId,
              action: "regenerate_title",
              titleRegeneration: { requestId: regenerating.commandId },
            });
            const promptedProjection = yield* waitForProjection(
              orchestrator,
              promptedThread.threadId,
              (projection) => projection.runs.some((run) => run.status === "completed"),
            );
            expect(promptedProjection.thread.lineage.parentThreadId).toBeNull();
            expect(
              promptedProjection.messages
                .filter((message) => message.role === "user")
                .map((message) => message.text),
            ).toEqual([createdThreadPrompt]);
            const createdThreadItems = (yield* orchestrator.getThreadProjection(
              parentThreadId,
            )).visibleTurnItems
              .map((row) => row.item)
              .filter((item) => item.type === "thread_created");
            expect(
              createdThreadItems.map((item) => ({
                targetThreadId: item.targetThreadId,
                targetRunId: item.targetRunId,
                title: item.title,
                providerInstanceId: item.targetProviderInstanceId,
                model: item.targetModel,
              })),
            ).toEqual([
              {
                targetThreadId: emptyThread.threadId,
                targetRunId: null,
                title: emptyThread.title,
                providerInstanceId: codexInstanceId,
                model: codexModel,
              },
              {
                targetThreadId: promptedThread.threadId,
                targetRunId: promptedThread.runId,
                title: promptedThread.title,
                providerInstanceId: claudeInstanceId,
                model: claudeModel,
              },
            ]);

            const repeatedCreateCall = yield* invoke("create_threads", createInput);
            const repeatedCreated = yield* decodeCreateThreadsResult(
              repeatedCreateCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(repeatedCreated.threads.map((thread) => thread.threadId)).toEqual(
              created.threads.map((thread) => thread.threadId),
            );
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).visibleTurnItems.filter(
                (row) => {
                  if (row.item.type !== "thread_created") return false;
                  const targetThreadId = row.item.targetThreadId;
                  return created.threads.some((thread) => thread.threadId === targetThreadId);
                },
              ),
            ).toHaveLength(2);

            const promptedReadCall = yield* invoke("t3_thread_read", {
              threadId: promptedThread.threadId,
              limit: 1,
            });
            const promptedRead = yield* decodeThreadReadResult(
              promptedReadCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(promptedRead.thread.status).toBe("completed");
            expect(promptedRead.thread).toMatchObject({
              createdBy: "agent",
              creationSource: "mcp",
            });
            expect(promptedRead.items.map((item) => item.type)).toEqual(["assistant_message"]);
            expect(promptedRead.items[0]?.text).toBe(`Claude completed: ${createdThreadPrompt}`);
            const earlierPosition = promptedRead.earlierPosition;
            if (earlierPosition === null) {
              return yield* Effect.die(new Error("Missing cursor for the earlier user message."));
            }
            const promptedReadEarlierCall = yield* invoke("t3_thread_read", {
              threadId: promptedThread.threadId,
              beforePosition: earlierPosition,
              limit: 1,
            });
            const promptedReadEarlier = yield* decodeThreadReadResult(
              promptedReadEarlierCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(promptedReadEarlier.items.map((item) => item.type)).toEqual(["user_message"]);
            expect(promptedReadEarlier.items[0]).toMatchObject({
              text: createdThreadPrompt,
              createdBy: "agent",
              creationSource: "mcp",
            });
            expect(promptedReadEarlier.earlierPosition).toBeNull();

            const forkedThreadId = ThreadId.make("thread:mcp-orchestrator-inherited-read");
            yield* orchestrator.dispatch({
              type: "thread.fork",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-orchestrator-inherited-read"),
              sourceThreadId: promptedThread.threadId,
              targetThreadId: forkedThreadId,
              sourcePoint: { type: "latest_stable" },
              title: "Inherited read thread",
            });
            const forkedProjection = yield* orchestrator.getThreadProjection(forkedThreadId);
            expect(forkedProjection.messages).toEqual([]);
            expect(
              forkedProjection.visibleTurnItems.some(
                (row) =>
                  row.sourceThreadId === promptedThread.threadId &&
                  row.item.type === "user_message",
              ),
            ).toBe(true);

            const forkedReadCall = yield* invoke("t3_thread_read", {
              threadId: forkedThreadId,
            });
            const forkedRead = yield* decodeThreadReadResult(forkedReadCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(
              forkedRead.items.find((item) => item.text === createdThreadPrompt),
            ).toMatchObject({
              sourceThreadId: promptedThread.threadId,
              createdBy: "agent",
              creationSource: "mcp",
            });

            const ordinaryLoopPrompt = "Run an ordinary thread loop iteration.";
            const replyTo = {
              environmentId: invocation.environmentId,
              threadId: promptedThread.threadId,
              messageId: promptedReadEarlier.items[0]!.messageId!,
            };
            const invalidReply = yield* invoke("t3_thread_send", {
              threadId: emptyThread.threadId,
              message: ordinaryLoopPrompt,
              replyTo: { ...replyTo, messageId: "missing-question" },
              clientRequestId: "ordinary-loop-invalid-reply",
            });
            expect(declaredFailure(invalidReply)).toMatchObject({ code: "invalid_request" });
            const sendCall = yield* invoke("t3_thread_send", {
              threadId: emptyThread.threadId,
              message: ordinaryLoopPrompt,
              clientRequestId: "ordinary-loop-send-1",
              replyTo,
            });
            const sent = yield* decodeThreadSendResult(sendCall.structuredContent).pipe(
              Effect.orDie,
            );
            const sentSource = yield* orchestrator.getThreadProjection(emptyThread.threadId);
            expect(
              sentSource.messages.find((message) => message.id === sent.messageId),
            ).toMatchObject({
              senderThreadId: parentThreadId,
              replyTo,
            });
            expect(
              sentSource.turnItems.find(
                (item) => item.type === "user_message" && item.messageId === sent.messageId,
              ),
            ).toMatchObject({
              senderThreadId: parentThreadId,
              replyTo,
            });
            expect(["accepted", "started"]).toContain(sent.delivery);
            const waitCall = yield* invoke("t3_thread_wait", {
              threadId: emptyThread.threadId,
              runId: sent.runId,
              timeoutMs: 10_000,
            });
            const waited = yield* decodeThreadWaitResult(waitCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(waited).toMatchObject({
              runId: sent.runId,
              status: "completed",
              timedOut: false,
            });
            const replyReadCall = yield* invoke("t3_thread_read", {
              threadId: emptyThread.threadId,
            });
            const replyRead = yield* decodeThreadReadResult(replyReadCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(
              replyRead.items.find((item) => item.messageId === sent.messageId)?.replyTo,
            ).toEqual(replyTo);
            const repeatedSendCall = yield* invoke("t3_thread_send", {
              threadId: emptyThread.threadId,
              message: ordinaryLoopPrompt,
              clientRequestId: "ordinary-loop-send-1",
              replyTo,
            });
            const repeatedSend = yield* decodeThreadSendResult(
              repeatedSendCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(repeatedSend).toMatchObject({ runId: sent.runId, delivery: "started" });
            expect(
              (yield* orchestrator.getThreadProjection(emptyThread.threadId)).runs,
            ).toHaveLength(1);

            const activeThreadCall = yield* invoke("create_threads", {
              threads: [{ prompt: cancellationPrompt, title: "Managed active thread" }],
              clientRequestId: "managed-active-thread-1",
            });
            const activeThread = (yield* decodeCreateThreadsResult(
              activeThreadCall.structuredContent,
            ).pipe(Effect.orDie)).threads[0]!;
            const activeThreadItem = (yield* orchestrator.getThreadProjection(
              parentThreadId,
            )).visibleTurnItems
              .map((row) => row.item)
              .find(
                (item) =>
                  item.type === "thread_created" && item.targetThreadId === activeThread.threadId,
              );
            expect(activeThreadItem).toMatchObject({
              type: "thread_created",
              title: "Managed active thread",
              targetThreadId: activeThread.threadId,
              targetRunId: activeThread.runId,
              targetProviderInstanceId: codexInstanceId,
              targetModel: codexModel,
            });
            const activeProjection = yield* waitForProjection(
              orchestrator,
              activeThread.threadId,
              (projection) =>
                projection.runs.some((run) => run.status === "running") &&
                projection.providerTurns.some((turn) => turn.status === "running"),
            );
            const activeRun = activeProjection.runs[0]!;
            const activeTimeoutCall = yield* invoke("t3_thread_wait", {
              threadId: activeThread.threadId,
              runId: activeRun.id,
              timeoutMs: 1,
            });
            const activeTimeout = yield* decodeThreadWaitResult(
              activeTimeoutCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(activeTimeout).toMatchObject({
              runId: activeRun.id,
              status: "running",
              timedOut: true,
            });
            const steerCall = yield* invoke("t3_thread_send", {
              threadId: activeThread.threadId,
              message: "Include the latest parent guidance before finishing.",
              mode: "steer",
              clientRequestId: "managed-active-steer-1",
            });
            const steered = yield* decodeThreadSendResult(steerCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(steered).toMatchObject({
              runId: activeRun.id,
              delivery: "accepted",
            });
            const steeredSource = yield* orchestrator.getThreadProjection(activeThread.threadId);
            expect(
              steeredSource.messages.find((message) => message.id === steered.messageId),
            ).toMatchObject({
              senderThreadId: parentThreadId,
            });
            expect(
              steeredSource.turnItems.find(
                (item) => item.type === "user_message" && item.messageId === steered.messageId,
              ),
            ).toMatchObject({
              senderThreadId: parentThreadId,
            });
            const interruptCall = yield* invoke("t3_thread_interrupt", {
              threadId: activeThread.threadId,
              reason: "The orchestration loop has enough evidence.",
              clientRequestId: "managed-active-interrupt-1",
            });
            const interrupted = yield* decodeThreadInterruptResult(
              interruptCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(interrupted).toMatchObject({
              runId: activeRun.id,
              status: "interrupt_requested",
            });
            const interruptedWaitCall = yield* invoke("t3_thread_wait", {
              threadId: activeThread.threadId,
              runId: activeRun.id,
              timeoutMs: 10_000,
            });
            const interruptedWait = yield* decodeThreadWaitResult(
              interruptedWaitCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(interruptedWait.status).toBe("interrupted");
            const repeatedInterruptCall = yield* invoke("t3_thread_interrupt", {
              threadId: activeThread.threadId,
              runId: activeRun.id,
            });
            const repeatedInterrupt = yield* decodeThreadInterruptResult(
              repeatedInterruptCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(repeatedInterrupt.status).toBe("interrupted");

            const foreignThreadId = ThreadId.make("thread:mcp-foreign-project");
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-foreign-project:create"),
              threadId: foreignThreadId,
              projectId: foreignProjectId,
              title: "Foreign project thread",
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            const foreignOrganizeCall = yield* invoke("t3_thread_organize", {
              threadId: foreignThreadId,
              action: "pin",
            });
            expect(foreignOrganizeCall.isError).toBe(false);
            expect((yield* orchestrator.getThreadShell(foreignThreadId))?.pinnedAt).not.toBeNull();

            const foreignReadCall = yield* invoke("t3_thread_read", {
              threadId: foreignThreadId,
            });
            expect(foreignReadCall.structuredContent).toMatchObject({
              thread: { threadId: foreignThreadId, projectId: foreignProjectId },
            });
            const foreignUpdateCall = yield* invoke("t3_thread_update", {
              threadId: foreignThreadId,
              action: "rename",
              title: "Renamed from another project",
            });
            expect(foreignUpdateCall.structuredContent).toMatchObject({
              threadId: foreignThreadId,
              title: "Renamed from another project",
            });
            const foreignListCall = yield* invoke("t3_thread_list", {
              projectId: foreignProjectId,
            });
            const foreignListed = yield* decodeThreadListResult(
              foreignListCall.structuredContent,
            ).pipe(Effect.orDie);
            expect(foreignListed.threads.map((thread) => thread.threadId)).toEqual([
              foreignThreadId,
            ]);
            const listCall = yield* invoke("t3_thread_list", {
              includeSubagents: false,
              limit: 100,
            });
            const listed = yield* decodeThreadListResult(listCall.structuredContent).pipe(
              Effect.orDie,
            );
            expect(listed.projectId).toBe(projectId);
            expect(listed.threads.map((thread) => thread.threadId)).toEqual(
              expect.arrayContaining([
                parentThreadId,
                emptyThread.threadId,
                promptedThread.threadId,
                activeThread.threadId,
              ]),
            );
            expect(
              listed.threads.find((thread) => thread.threadId === emptyThread.threadId),
            ).toMatchObject({
              createdBy: "agent",
              creationSource: "mcp",
            });
            expect(listed.threads.some((thread) => thread.threadId === foreignThreadId)).toBe(
              false,
            );
            expect(
              listed.threads.some((thread) => thread.relationshipToParent === "subagent"),
            ).toBe(false);

            const upgradedCall = yield* invoke("delegate_task", {
              task: cancellationPrompt,
              target: {
                providerInstanceId: codexInstanceId,
                model: codexModel,
              },
              mode: "wait",
              timeoutMs: 1,
              clientRequestId: "delegate-wait-upgrade-1",
            });
            const upgradedDelegated = yield* decodeDelegateTaskResult(
              upgradedCall.structuredContent,
            ).pipe(Effect.orDie);
            yield* waitForProjection(
              orchestrator,
              upgradedDelegated.childThreadId,
              (projection) =>
                projection.runs.some(
                  (run) => run.id === upgradedDelegated.childRunId && run.status === "running",
                ) && projection.providerTurns.some((turn) => turn.status === "running"),
            );
            expect(
              yield* decodeDelegateTaskResult(
                (yield* invoke("task_status", { taskId: upgradedDelegated.taskId }))
                  .structuredContent,
              ).pipe(Effect.orDie),
            ).toMatchObject({ status: "running" });
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === upgradedDelegated.taskId,
              )?.completionWake,
            ).toBe("always");
            const upgradeCancelCall = yield* invoke("task_cancel", {
              taskId: upgradedDelegated.taskId,
              reason: "Terminalize while the parent run is live.",
              clientRequestId: "cancel-wait-upgrade-1",
            });
            expect(upgradeCancelCall.isError).toBe(false);
            yield* waitForProjection(orchestrator, parentThreadId, (projection) =>
              projection.subagents.some(
                (task) => task.id === upgradedDelegated.taskId && task.status === "interrupted",
              ),
            );
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === upgradedDelegated.taskId,
              )?.completionDelivery,
            ).toMatchObject({ state: "disposed" });
            yield* expectOffersToStay(parentThreadId, parentRun.id, []);

            const questionWait = yield* invoke("delegate_task", {
              task: cancellationPrompt,
              title: "Wait question",
              target: { providerInstanceId: codexInstanceId, model: codexModel },
              mode: "wait",
              timeoutMs: 30_000,
              clientRequestId: "delegate-wait-question-1",
            }).pipe(Effect.forkChild);
            const question = (yield* waitForProjection(orchestrator, parentThreadId, (p) =>
              p.subagents.some(
                (task) => task.title === "Wait question" && task.childThreadId !== null,
              ),
            )).subagents.find((task) => task.title === "Wait question")!;
            const asking = yield* waitForProjection(orchestrator, question.childThreadId!, (p) =>
              p.providerTurns.some((turn) => turn.status === "running"),
            );
            const askedAt = yield* DateTime.now;
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  id: EventId.make("event:wait-question:live"),
                  type: "runtime-request.updated",
                  threadId: question.childThreadId!,
                  occurredAt: askedAt,
                  payload: {
                    id: RuntimeRequestId.make("request:wait-question"),
                    nodeId: question.id,
                    providerTurnId: null,
                    nativeRequestRef: null,
                    kind: "user_input",
                    status: "pending",
                    responseCapability: {
                      type: "live",
                      providerSessionId: asking.providerSessions[0]!.id,
                    },
                    createdAt: askedAt,
                    resolvedAt: null,
                  },
                },
              ],
            });
            expect((yield* Fiber.join(questionWait)).structuredContent).toMatchObject({
              status: "running",
              hasPendingQuestion: true,
              waitTimedOut: false,
            });
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === question.id,
              )?.completionWake,
            ).toBe("always");
            yield* invoke("task_cancel", {
              taskId: question.id,
              clientRequestId: "cancel-wait-question-1",
            });
            yield* waitForProjection(orchestrator, parentThreadId, (p) =>
              p.subagents.some((task) => task.id === question.id && task.status === "interrupted"),
            );

            const terminalUpgrade = yield* orchestrator.dispatch({
              type: "delegated_task.wake-policy",
              commandId: CommandId.make("command:mcp-parent:wake-policy-terminal"),
              parentThreadId,
              taskId: delegated.taskId,
              completionWake: "always",
            });
            expect(
              terminalUpgrade.storedEvents.some(
                (stored) =>
                  stored.event.type === "subagent.updated" &&
                  stored.event.payload.id === delegated.taskId &&
                  stored.event.payload.completionWake === "always",
              ),
            ).toBe(true);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === delegated.taskId,
              )?.completionWake,
            ).toBe("always");
            yield* expectOffersToStay(parentThreadId, parentRun.id, []);

            const legacyDispatch = yield* orchestrator.dispatch({
              type: "delegated_task.request",
              createdBy: "agent",
              creationSource: "mcp",
              commandId: CommandId.make("command:mcp-parent:delegate-legacy"),
              parentThreadId,
              parentRunId: parentRun.id,
              parentNodeId: parentRootNodeId,
              task: cancellationPrompt,
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
            });
            const legacyTaskEvent = legacyDispatch.storedEvents.find(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.origin === "app_owned",
            );
            if (legacyTaskEvent?.event.type !== "subagent.updated") {
              return yield* Effect.die(new Error("Legacy delegated task projection missing."));
            }
            const legacyTask = legacyTaskEvent.event.payload;
            expect(legacyTask.completionWake).toBeUndefined();
            if (legacyTask.childThreadId === null) {
              return yield* Effect.die(new Error("Legacy delegated task child thread missing."));
            }
            const legacyChildThreadId = legacyTask.childThreadId;
            yield* waitForProjection(orchestrator, legacyChildThreadId, (projection) =>
              projection.providerTurns.some((turn) => turn.status === "running"),
            );
            yield* expectOffersToStay(parentThreadId, parentRun.id, []);

            const stopQueuedDispatch = yield* orchestrator.dispatch({
              type: "delegated_task.request",
              createdBy: "agent",
              creationSource: "mcp",
              commandId: CommandId.make("command:mcp-parent:stop-queued-delivery"),
              parentThreadId,
              parentRunId: parentRun.id,
              parentNodeId: parentRootNodeId,
              task: "Complete the stop barrier delivery task.",
              modelSelection: claudeSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              completionWake: "always",
            });
            const stopQueuedTaskEvent = stopQueuedDispatch.storedEvents.find(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.origin === "app_owned",
            );
            if (stopQueuedTaskEvent?.event.type !== "subagent.updated") {
              return yield* Effect.die(
                new Error("Stop barrier delegated task projection missing."),
              );
            }
            const stopQueuedTaskId = stopQueuedTaskEvent.event.payload.id;
            const stopQueuedProjection = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.subagents.find((task) => task.id === stopQueuedTaskId)?.status ===
                  "completed" &&
                projection.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion
                  ?.delivery !== null &&
                projection.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion
                  ?.delivery !== undefined,
            );
            const stopQueuedDelivery = stopQueuedProjection.runs.find(
              (run) => run.id === parentRun.id,
            )?.delegatedCompletion?.delivery;
            if (stopQueuedDelivery === undefined || stopQueuedDelivery === null) {
              return yield* Effect.die(new Error("Stop barrier delivery reservation missing."));
            }
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:mcp-parent:dispatch-stop-queued-delivery"),
              threadId: parentThreadId,
              messageId: stopQueuedDelivery.messageId,
              text: "Delegated task reached a terminal state.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: {
                parentRunId: parentRun.id,
                generation: stopQueuedDelivery.generation,
                taskIds: stopQueuedDelivery.taskIds,
              },
            });
            const queuedStopDelivery = yield* waitForProjection(
              orchestrator,
              parentThreadId,
              (projection) =>
                projection.runs.some(
                  (run) =>
                    run.userMessageId === stopQueuedDelivery.messageId && run.status === "queued",
                ),
            );
            const queuedStopDeliveryRun = queuedStopDelivery.runs.find(
              (run) => run.userMessageId === stopQueuedDelivery.messageId,
            );
            if (queuedStopDeliveryRun === undefined) {
              return yield* Effect.die(new Error("Queued stop barrier delivery missing."));
            }
            yield* SubscriptionRef.set(continuationOffers, []);

            const parentStop = yield* orchestrator.dispatch({
              type: "run.interrupt",
              commandId: CommandId.make("command:mcp-parent:interrupt-wake"),
              threadId: parentThreadId,
              runId: parentRun.id,
              reason: "Settle the parent before the legacy child terminalizes.",
            });
            yield* waitForProjection(orchestrator, parentThreadId, (projection) =>
              projection.runs.every(
                (run) =>
                  run.status !== "preparing" &&
                  run.status !== "starting" &&
                  run.status !== "running",
              ),
            );
            const stoppedParent = yield* orchestrator.getThreadProjection(parentThreadId);
            expect(stoppedParent.runs.some((run) => run.id === parentRun.id)).toBe(true);
            expect(
              parentStop.storedEvents.some(
                (stored) =>
                  stored.event.type === "run.updated" &&
                  stored.event.payload.id === parentRun.id &&
                  stored.event.payload.delegatedCompletion?.disposition === "stopped",
              ),
            ).toBe(true);
            expect(
              stoppedParent.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion,
            ).toMatchObject({ disposition: "stopped", delivery: null });
            expect(
              stoppedParent.runs.find((run) => run.id === queuedStopDeliveryRun.id)?.status,
            ).toBe("cancelled");
            expect(
              stoppedParent.subagents.find((task) => task.id === legacyTask.id)?.completionDelivery,
            ).toMatchObject({ state: "disposed" });
            const legacyChildRun = (yield* orchestrator.getThreadProjection(
              legacyChildThreadId,
            )).runs.find((run) => run.status === "running");
            if (legacyChildRun === undefined) {
              return yield* Effect.die(
                new Error("Still-running child was missing after parent Stop."),
              );
            }
            yield* orchestrator.dispatch({
              type: "run.interrupt",
              commandId: CommandId.make("command:mcp-parent:interrupt-legacy-after-parent-stop"),
              threadId: legacyChildThreadId,
              runId: legacyChildRun.id,
              reason: "Terminalize after the parent Stop barrier.",
            });
            yield* waitForProjection(orchestrator, legacyChildThreadId, (projection) =>
              projection.runs.some((run) => run.status === "interrupted"),
            );
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === legacyTask.id,
              )?.completionDelivery,
            ).toMatchObject({ state: "disposed" });
            yield* expectOffersToStay(parentThreadId, parentRun.id, []);

            const settledUpgrade = yield* orchestrator.dispatch({
              type: "delegated_task.wake-policy",
              commandId: CommandId.make("command:mcp-parent:wake-policy-settled"),
              parentThreadId,
              taskId: legacyTask.id,
              completionWake: "always",
            });
            expect(
              settledUpgrade.storedEvents.some(
                (stored) =>
                  stored.event.type === "subagent.updated" &&
                  stored.event.payload.id === legacyTask.id &&
                  stored.event.payload.completionWake === "always",
              ),
            ).toBe(true);
            expect(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === legacyTask.id,
              )?.completionWake,
            ).toBe("always");
            yield* expectOffersToStay(parentThreadId, parentRun.id, []);
          });
          const late = Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const lateParentThreadId = ThreadId.make("thread:mcp-late-completion-parent");
            const lateParentGate = yield* Deferred.make<void>();
            const lateDeliveryGate = yield* Deferred.make<void>();
            parentTerminalGates.set(lateParentThreadId, lateParentGate);
            deliveryTerminalGates.set(lateParentThreadId, lateDeliveryGate);
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-late-parent:create"),
              threadId: lateParentThreadId,
              projectId,
              title: "Late completion parent",
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-late-parent:start"),
              threadId: lateParentThreadId,
              messageId: MessageId.make("message:mcp-late-parent:start"),
              text: "Hold this parent until its completion delivery is queued.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "start_immediately" },
            });
            const lateParentProjection = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.runs.some((run) => run.status === "running") &&
                projection.providerTurns.some((turn) => turn.status === "running"),
            );
            const lateParentRun = lateParentProjection.runs.find((run) => run.status === "running");
            if (lateParentRun?.rootNodeId === null || lateParentRun === undefined) {
              return yield* Effect.die(new Error("Late completion parent run missing."));
            }
            const earlyLateDelivery = yield* orchestrator.dispatch({
              type: "delegated_task.request",
              createdBy: "agent",
              creationSource: "mcp",
              commandId: CommandId.make("command:mcp-late-parent:early-task"),
              parentThreadId: lateParentThreadId,
              parentRunId: lateParentRun.id,
              parentNodeId: lateParentRun.rootNodeId,
              task: "Complete before the first delivery starts.",
              modelSelection: claudeSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              completionWake: "always",
            });
            const lateChild = yield* orchestrator.dispatch({
              type: "delegated_task.request",
              createdBy: "agent",
              creationSource: "mcp",
              commandId: CommandId.make("command:mcp-late-parent:late-task"),
              parentThreadId: lateParentThreadId,
              parentRunId: lateParentRun.id,
              parentNodeId: lateParentRun.rootNodeId,
              task: cancellationPrompt,
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              completionWake: "always",
            });
            const earlyLateTask = taskFromDispatch(earlyLateDelivery);
            const lateTask = taskFromDispatch(lateChild);
            const thirdLateChild = yield* orchestrator.dispatch({
              type: "delegated_task.request",
              createdBy: "agent",
              creationSource: "mcp",
              commandId: CommandId.make("command:mcp-late-parent:third-late-task"),
              parentThreadId: lateParentThreadId,
              parentRunId: lateParentRun.id,
              parentNodeId: lateParentRun.rootNodeId,
              task: cancellationPrompt,
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              completionWake: "always",
            });
            const thirdLateTask = taskFromDispatch(thirdLateChild);
            const fourthLateTask = taskFromDispatch(
              yield* orchestrator.dispatch({
                type: "delegated_task.request",
                createdBy: "agent",
                creationSource: "mcp",
                commandId: CommandId.make("command:mcp-late-parent:fourth-late-task"),
                parentThreadId: lateParentThreadId,
                parentRunId: lateParentRun.id,
                parentNodeId: lateParentRun.rootNodeId,
                task: cancellationPrompt,
                modelSelection: codexSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                completionWake: "always",
              }),
            );
            if (
              lateTask.childThreadId === null ||
              thirdLateTask.childThreadId === null ||
              fourthLateTask.childThreadId === null
            ) {
              return yield* Effect.die(new Error("Late completion child thread missing."));
            }
            const beforeFirstDelivery = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.subagents.find((task) => task.id === earlyLateTask.id)?.status ===
                  "completed" &&
                projection.subagents.find((task) => task.id === lateTask.id)?.status ===
                  "running" &&
                projection.runs.find((run) => run.id === lateParentRun.id)?.delegatedCompletion
                  ?.delivery !== null &&
                projection.runs.find((run) => run.id === lateParentRun.id)?.delegatedCompletion
                  ?.delivery !== undefined,
            );
            const firstLateDelivery = beforeFirstDelivery.runs.find(
              (run) => run.id === lateParentRun.id,
            )?.delegatedCompletion?.delivery;
            if (firstLateDelivery === undefined || firstLateDelivery === null) {
              return yield* Effect.die(new Error("First late completion delivery missing."));
            }
            yield* waitForContinuationOffers(lateParentThreadId, lateParentRun.id, [
              firstLateDelivery,
            ]);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:mcp-late-parent:dispatch-first-delivery"),
              threadId: lateParentThreadId,
              messageId: firstLateDelivery.messageId,
              text: "Delegated task reached a terminal state.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: {
                parentRunId: lateParentRun.id,
                generation: firstLateDelivery.generation,
                taskIds: firstLateDelivery.taskIds,
              },
            });
            yield* Deferred.succeed(lateParentGate, undefined);
            const activeFirstDelivery = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.runs.some(
                  (run) =>
                    run.userMessageId === firstLateDelivery.messageId && run.status === "running",
                ),
            );
            const activeFirstDeliveryRun = activeFirstDelivery.runs.find(
              (run) => run.userMessageId === firstLateDelivery.messageId,
            );
            if (activeFirstDeliveryRun === undefined) {
              return yield* Effect.die(new Error("First late completion delivery did not start."));
            }
            const lateChildProjection = yield* orchestrator.getThreadProjection(
              lateTask.childThreadId,
            );
            const lateChildRun = lateChildProjection.runs[0];
            if (lateChildRun === undefined) {
              return yield* Effect.die(new Error("Late completion child run missing."));
            }
            yield* orchestrator.dispatch({
              type: "run.interrupt",
              commandId: CommandId.make("command:mcp-late-parent:interrupt-late-child"),
              threadId: lateTask.childThreadId,
              runId: lateChildRun.id,
              reason: "Terminalize after the first completion delivery started.",
            });
            yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.subagents.find((task) => task.id === lateTask.id)?.completionDelivery
                  ?.state === "pending",
            );
            yield* Deferred.succeed(lateDeliveryGate, undefined);
            const successorReserved = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) => {
                const delivery = projection.runs.find((run) => run.id === lateParentRun.id)
                  ?.delegatedCompletion?.delivery;
                return (
                  delivery !== undefined &&
                  delivery !== null &&
                  delivery.generation === firstLateDelivery.generation + 1 &&
                  delivery.taskIds.length === 1 &&
                  delivery.taskIds[0] === lateTask.id
                );
              },
            );
            const successorDelivery = successorReserved.runs.find(
              (run) => run.id === lateParentRun.id,
            )?.delegatedCompletion?.delivery;
            expect(successorDelivery).toMatchObject({
              generation: firstLateDelivery.generation + 1,
              taskIds: [lateTask.id],
            });
            if (successorDelivery === undefined || successorDelivery === null) {
              return yield* Effect.die(new Error("Late completion successor delivery missing."));
            }
            yield* waitForContinuationOffers(lateParentThreadId, lateParentRun.id, [
              firstLateDelivery,
              successorDelivery,
            ]);
            yield* expectOffersToStay(lateParentThreadId, lateParentRun.id, [
              firstLateDelivery,
              successorDelivery,
            ]);
            expect(
              successorReserved.runs.filter((run) => {
                const message = successorReserved.messages.find(
                  (candidate) => candidate.id === run.userMessageId,
                );
                return message?.delegatedCompletion?.parentRunId === lateParentRun.id;
              }),
            ).toHaveLength(1);
            const successorGate = yield* Deferred.make<void>();
            deliveryTerminalGates.set(lateParentThreadId, successorGate);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:mcp-late-parent:dispatch-successor-delivery"),
              threadId: lateParentThreadId,
              messageId: successorDelivery.messageId,
              text: "Delegated task reached a terminal state.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: {
                parentRunId: lateParentRun.id,
                generation: successorDelivery.generation,
                taskIds: successorDelivery.taskIds,
              },
            });
            const activeSuccessor = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.runs.some(
                  (run) =>
                    run.userMessageId === successorDelivery.messageId && run.status === "running",
                ),
            );
            const activeSuccessorRun = activeSuccessor.runs.find(
              (run) => run.userMessageId === successorDelivery.messageId,
            );
            if (activeSuccessorRun === undefined) {
              return yield* Effect.die(new Error("Late completion successor did not start."));
            }
            expect(activeSuccessor.turnItems).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  type: "notification",
                  runId: activeSuccessorRun.id,
                  source: {
                    kind: "delegated_task",
                    taskIds: successorDelivery.taskIds,
                    childThreadId: lateTask.childThreadId,
                  },
                  outcome: "cancelled",
                  summary: `Delegated task "${cancellationPrompt}" stopped`,
                }),
              ]),
            );
            expect(
              activeSuccessor.turnItems.some(
                (item) =>
                  item.type === "user_message" && item.messageId === successorDelivery.messageId,
              ),
            ).toBe(false);
            for (const [label, childThreadId] of [
              ["third", thirdLateTask.childThreadId],
              ["fourth", fourthLateTask.childThreadId],
            ] as const) {
              const childProjection = yield* waitForProjection(
                orchestrator,
                childThreadId,
                (projection) =>
                  projection.runs.some((run) => run.status === "running") &&
                  projection.providerTurns.some((turn) => turn.status === "running"),
              );
              const childRun = childProjection.runs.find((run) => run.status === "running");
              if (childRun === undefined) {
                return yield* Effect.die(new Error(`${label} late completion child run missing.`));
              }
              yield* orchestrator.dispatch({
                type: "run.interrupt",
                commandId: CommandId.make(`command:mcp-late-parent:interrupt-${label}-late-child`),
                threadId: childThreadId,
                runId: childRun.id,
                reason: "Terminalize while the successor delivery is running.",
              });
            }
            const pendingDuringSuccessor = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                [thirdLateTask.id, fourthLateTask.id].every(
                  (taskId) =>
                    projection.subagents.find((task) => task.id === taskId)?.completionDelivery
                      ?.state === "pending",
                ),
            );
            expect(
              pendingDuringSuccessor.runs.find((run) => run.id === lateParentRun.id)
                ?.delegatedCompletion?.delivery,
            ).toMatchObject({
              generation: successorDelivery.generation,
              taskIds: successorDelivery.taskIds,
            });
            yield* expectOffersToStay(lateParentThreadId, lateParentRun.id, [
              firstLateDelivery,
              successorDelivery,
            ]);
            yield* Deferred.succeed(successorGate, undefined);
            const batchedReserved = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) => {
                const delivery = projection.runs.find((run) => run.id === lateParentRun.id)
                  ?.delegatedCompletion?.delivery;
                return (
                  delivery !== undefined &&
                  delivery !== null &&
                  delivery.generation === successorDelivery.generation + 1 &&
                  projection.runs.find((run) => run.id === activeSuccessorRun.id)?.status ===
                    "completed"
                );
              },
            );
            const batchedDelivery = batchedReserved.runs.find((run) => run.id === lateParentRun.id)
              ?.delegatedCompletion?.delivery;
            if (batchedDelivery === undefined || batchedDelivery === null) {
              return yield* Effect.die(new Error("Batched late completion delivery missing."));
            }
            expect([...batchedDelivery.taskIds].toSorted()).toEqual(
              [thirdLateTask.id, fourthLateTask.id].toSorted(),
            );
            expect(
              [lateTask.id, thirdLateTask.id, fourthLateTask.id].map(
                (taskId) =>
                  batchedReserved.subagents.find((task) => task.id === taskId)?.completionDelivery
                    ?.state,
              ),
            ).toEqual(["delivered", "claimed", "claimed"]);
            yield* waitForContinuationOffers(lateParentThreadId, lateParentRun.id, [
              firstLateDelivery,
              successorDelivery,
              batchedDelivery,
            ]);
            yield* expectOffersToStay(lateParentThreadId, lateParentRun.id, [
              firstLateDelivery,
              successorDelivery,
              batchedDelivery,
            ]);
            expect(
              batchedReserved.runs.filter((run) => {
                const message = batchedReserved.messages.find(
                  (candidate) => candidate.id === run.userMessageId,
                );
                return (
                  message?.delegatedCompletion?.parentRunId === lateParentRun.id &&
                  run.status !== "completed"
                );
              }),
            ).toHaveLength(0);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:mcp-late-parent:dispatch-batched-delivery"),
              threadId: lateParentThreadId,
              messageId: batchedDelivery.messageId,
              text: "Delegated tasks reached terminal states.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: {
                parentRunId: lateParentRun.id,
                generation: batchedDelivery.generation,
                taskIds: batchedDelivery.taskIds,
              },
            });
            const drainedCohort = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.runs.find((run) => run.id === lateParentRun.id)?.delegatedCompletion
                  ?.delivery === null &&
                projection.runs.some(
                  (run) =>
                    run.userMessageId === batchedDelivery.messageId && run.status === "completed",
                ),
            );
            expect(
              [earlyLateTask.id, lateTask.id, thirdLateTask.id, fourthLateTask.id].map(
                (taskId) =>
                  drainedCohort.subagents.find((task) => task.id === taskId)?.completionDelivery
                    ?.state,
              ),
            ).toEqual(["delivered", "delivered", "delivered", "delivered"]);
            yield* expectOffersToStay(lateParentThreadId, lateParentRun.id, [
              firstLateDelivery,
              successorDelivery,
              batchedDelivery,
            ]);

            const removeParentGate = yield* Deferred.make<void>();
            parentTerminalGates.set(lateParentThreadId, removeParentGate);
            const removeParentMessageId = MessageId.make("message:mcp-late-parent:remove-start");
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-late-parent:remove-start"),
              threadId: lateParentThreadId,
              messageId: removeParentMessageId,
              text: "Keep the parent active while removing automatic delivery.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "start_immediately" },
            });
            const removeParentProjection = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.runs.some(
                  (run) => run.userMessageId === removeParentMessageId && run.status === "running",
                ),
            );
            const removeParentRun = removeParentProjection.runs.find(
              (run) => run.userMessageId === removeParentMessageId,
            );
            if (removeParentRun?.rootNodeId === null || removeParentRun === undefined) {
              return yield* Effect.die(new Error("Queue Remove parent run missing."));
            }
            const removeDelegation = yield* orchestrator.dispatch({
              type: "delegated_task.request",
              createdBy: "agent",
              creationSource: "mcp",
              commandId: CommandId.make("command:mcp-late-parent:remove-delegate"),
              parentThreadId: lateParentThreadId,
              parentRunId: removeParentRun.id,
              parentNodeId: removeParentRun.rootNodeId,
              task: "Complete before Queue Remove disposes this automatic delivery.",
              modelSelection: claudeSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              completionWake: "always",
            });
            const removeTaskEvent = removeDelegation.storedEvents.find(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.origin === "app_owned",
            );
            if (removeTaskEvent?.event.type !== "subagent.updated") {
              return yield* Effect.die(
                new Error("Queue Remove delegated task projection missing."),
              );
            }
            const removeTask = removeTaskEvent.event.payload;
            const removeReserved = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.subagents.find((task) => task.id === removeTask.id)?.status ===
                  "completed" &&
                projection.runs.find((run) => run.id === removeParentRun.id)?.delegatedCompletion
                  ?.delivery !== null &&
                projection.runs.find((run) => run.id === removeParentRun.id)?.delegatedCompletion
                  ?.delivery !== undefined,
            );
            const removeDelivery = removeReserved.runs.find((run) => run.id === removeParentRun.id)
              ?.delegatedCompletion?.delivery;
            if (removeDelivery === undefined || removeDelivery === null) {
              return yield* Effect.die(new Error("Queue Remove delivery reservation missing."));
            }
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:mcp-late-parent:remove-dispatch"),
              threadId: lateParentThreadId,
              messageId: removeDelivery.messageId,
              text: "Delegated task reached a terminal state.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: {
                parentRunId: removeParentRun.id,
                generation: removeDelivery.generation,
                taskIds: removeDelivery.taskIds,
              },
            });
            const removeQueued = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.runs.some(
                  (run) =>
                    run.userMessageId === removeDelivery.messageId && run.status === "queued",
                ),
            );
            const removeQueuedRun = removeQueued.runs.find(
              (run) => run.userMessageId === removeDelivery.messageId,
            );
            if (removeQueuedRun === undefined) {
              return yield* Effect.die(new Error("Queue Remove delivery did not queue."));
            }
            yield* SubscriptionRef.set(continuationOffers, []);
            yield* orchestrator.dispatch({
              type: "queued-run.cancel",
              commandId: CommandId.make("command:mcp-late-parent:remove-queued-delivery"),
              threadId: lateParentThreadId,
              runId: removeQueuedRun.id,
            });
            const removedDelivery = yield* waitForProjection(
              orchestrator,
              lateParentThreadId,
              (projection) =>
                projection.runs.find((run) => run.id === removeParentRun.id)?.delegatedCompletion
                  ?.disposition === "disposed" &&
                projection.runs.find((run) => run.id === removeQueuedRun.id)?.status ===
                  "cancelled" &&
                projection.subagents.find((task) => task.id === removeTask.id)?.completionDelivery
                  ?.state === "disposed",
            );
            expect(
              removedDelivery.runs.find((run) => run.id === removeParentRun.id)
                ?.delegatedCompletion,
            ).toMatchObject({ disposition: "disposed", delivery: null });
            expect(
              removedDelivery.subagents.find((task) => task.id === removeTask.id),
            ).toMatchObject({ result: expect.any(String), status: "completed" });
            yield* expectOffersToStay(lateParentThreadId, removeParentRun.id, []);
          });
          const fanout = Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const fanoutParentThreadId = ThreadId.make("thread:mcp-fanout-parent");
            const fanoutParentGate = yield* Deferred.make<void>();
            const firstFanoutDeliveryGate = yield* Deferred.make<void>();
            const secondFanoutDeliveryGate = yield* Deferred.make<void>();
            parentTerminalGates.set(fanoutParentThreadId, fanoutParentGate);
            deliveryTerminalGates.set(fanoutParentThreadId, firstFanoutDeliveryGate);
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-fanout-parent:create"),
              threadId: fanoutParentThreadId,
              projectId,
              title: "Fan-out parent",
              modelSelection: codexSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:mcp-fanout-parent:start"),
              threadId: fanoutParentThreadId,
              messageId: MessageId.make("message:mcp-fanout-parent:start"),
              text: "Fan out twelve review agents.",
              attachments: [],
              modelSelection: codexSelection,
              dispatchMode: { type: "start_immediately" },
            });
            const fanoutStarted = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                projection.runs.some((run) => run.status === "running") &&
                projection.providerTurns.some((turn) => turn.status === "running"),
            );
            const fanoutRun = fanoutStarted.runs.find((run) => run.status === "running");
            if (fanoutRun === undefined || fanoutRun.rootNodeId === null) {
              return yield* Effect.die(new Error("Fan-out parent run missing."));
            }
            const fanoutRootNodeId = fanoutRun.rootNodeId;
            const fanoutTasks = yield* Effect.forEach(
              Array.from({ length: 12 }, (_, index) => index),
              (index) =>
                orchestrator
                  .dispatch({
                    type: "delegated_task.request",
                    createdBy: "agent",
                    creationSource: "mcp",
                    commandId: CommandId.make(`command:mcp-fanout-parent:task-${index}`),
                    parentThreadId: fanoutParentThreadId,
                    parentRunId: fanoutRun.id,
                    parentNodeId: fanoutRootNodeId,
                    task: cancellationPrompt,
                    modelSelection: codexSelection,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    completionWake: "always",
                  })
                  .pipe(Effect.map(taskFromDispatch)),
            );
            type FanoutTask = (typeof fanoutTasks)[number];
            const finishFanoutChildren = (tasks: ReadonlyArray<FanoutTask>) =>
              Effect.forEach(
                tasks,
                (task) =>
                  Effect.gen(function* () {
                    const childThreadId = task.childThreadId;
                    if (childThreadId === null) {
                      return yield* Effect.die(new Error("Fan-out child thread missing."));
                    }
                    const child = yield* waitForProjection(
                      orchestrator,
                      childThreadId,
                      (projection) =>
                        projection.runs.some((run) => run.status === "running") &&
                        projection.providerTurns.some((turn) => turn.status === "running"),
                    );
                    const childRun = child.runs.find((run) => run.status === "running");
                    if (childRun === undefined) {
                      return yield* Effect.die(new Error("Fan-out child run missing."));
                    }
                    yield* orchestrator.dispatch({
                      type: "run.interrupt",
                      commandId: CommandId.make(`command:mcp-fanout-parent:finish-${task.id}`),
                      threadId: childThreadId,
                      runId: childRun.id,
                      reason: "Finish this fan-out child.",
                    });
                    yield* waitForProjection(orchestrator, childThreadId, (projection) =>
                      projection.runs.some(
                        (run) => run.id === childRun.id && run.status === "interrupted",
                      ),
                    );
                  }),
                { discard: true },
              );
            const fanoutDelivery = (projection: OrchestrationV2ThreadProjection) =>
              projection.runs.find((run) => run.id === fanoutRun.id)?.delegatedCompletion
                ?.delivery ?? null;
            const fanoutDeliveryRuns = (projection: OrchestrationV2ThreadProjection) =>
              projection.runs.filter(
                (run) =>
                  projection.messages.find((message) => message.id === run.userMessageId)
                    ?.delegatedCompletion?.parentRunId === fanoutRun.id,
              );
            const expectAtMostOneOutstandingDelivery = (
              projection: OrchestrationV2ThreadProjection,
            ) =>
              expect(
                fanoutDeliveryRuns(projection).filter(
                  (run) =>
                    run.status !== "completed" &&
                    run.status !== "failed" &&
                    run.status !== "cancelled" &&
                    run.status !== "interrupted",
                ).length,
              ).toBeLessThanOrEqual(1);
            const deliveryStates = (
              projection: OrchestrationV2ThreadProjection,
              tasks: ReadonlyArray<FanoutTask>,
            ) =>
              tasks.map(
                (task) =>
                  projection.subagents.find((candidate) => candidate.id === task.id)
                    ?.completionDelivery?.state,
              );
            const sortedIds = (ids: ReadonlyArray<string>) => [...ids].toSorted();
            const idsOf = (tasks: ReadonlyArray<FanoutTask>) =>
              sortedIds(tasks.map((task) => task.id));
            const dispatchFanoutDelivery = (
              label: string,
              delivery: OrchestrationV2DelegatedCompletionDelivery,
            ) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                createdBy: "agent",
                creationSource: "server",
                commandId: CommandId.make(`command:mcp-fanout-parent:dispatch-${label}`),
                threadId: fanoutParentThreadId,
                messageId: delivery.messageId,
                text: "Delegated tasks reached terminal states.",
                attachments: [],
                modelSelection: codexSelection,
                dispatchMode: { type: "queue_after_active" },
                delegatedCompletion: {
                  parentRunId: fanoutRun.id,
                  generation: delivery.generation,
                  taskIds: delivery.taskIds,
                },
              });
            const deliveryRunStatus = (
              projection: OrchestrationV2ThreadProjection,
              delivery: OrchestrationV2DelegatedCompletionDelivery,
            ) => projection.runs.find((run) => run.userMessageId === delivery.messageId)?.status;

            const beforeFirstStarts = fanoutTasks.slice(0, 2);
            const duringFirst = fanoutTasks.slice(2, 7);
            const beforeSecondStarts = fanoutTasks.slice(7, 10);
            const duringSecond = fanoutTasks.slice(10, 12);

            yield* finishFanoutChildren(beforeFirstStarts);
            const firstReserved = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                deliveryStates(projection, beforeFirstStarts).every(
                  (state) => state === "claimed",
                ) && fanoutDelivery(projection)?.taskIds.length === 2,
            );
            const firstFanoutDelivery = fanoutDelivery(firstReserved);
            if (firstFanoutDelivery === null) {
              return yield* Effect.die(new Error("First fan-out delivery missing."));
            }
            expect(sortedIds(firstFanoutDelivery.taskIds)).toEqual(idsOf(beforeFirstStarts));
            yield* waitForContinuationOffers(fanoutParentThreadId, fanoutRun.id, [
              firstFanoutDelivery,
            ]);
            yield* dispatchFanoutDelivery("first", firstFanoutDelivery);
            yield* Deferred.succeed(fanoutParentGate, undefined);
            yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) => deliveryRunStatus(projection, firstFanoutDelivery) === "running",
            );

            yield* finishFanoutChildren(duringFirst);
            const pendingDuringFirst = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                deliveryStates(projection, duringFirst).every((state) => state === "pending"),
            );
            expect(fanoutDelivery(pendingDuringFirst)).toEqual(firstFanoutDelivery);
            expectAtMostOneOutstandingDelivery(pendingDuringFirst);

            deliveryTerminalGates.set(fanoutParentThreadId, secondFanoutDeliveryGate);
            yield* Deferred.succeed(firstFanoutDeliveryGate, undefined);
            const secondReserved = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                deliveryRunStatus(projection, firstFanoutDelivery) === "completed" &&
                fanoutDelivery(projection)?.generation === firstFanoutDelivery.generation + 1,
            );
            expect(sortedIds(fanoutDelivery(secondReserved)?.taskIds ?? [])).toEqual(
              idsOf(duringFirst),
            );
            expect(deliveryStates(secondReserved, beforeFirstStarts)).toEqual([
              "delivered",
              "delivered",
            ]);

            yield* finishFanoutChildren(beforeSecondStarts);
            const secondJoined = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                deliveryStates(projection, beforeSecondStarts).every(
                  (state) => state === "claimed",
                ) && fanoutDelivery(projection)?.taskIds.length === 8,
            );
            const secondFanoutDelivery = fanoutDelivery(secondJoined);
            if (secondFanoutDelivery === null) {
              return yield* Effect.die(new Error("Second fan-out delivery missing."));
            }
            expect(sortedIds(secondFanoutDelivery.taskIds)).toEqual(
              idsOf([...duringFirst, ...beforeSecondStarts]),
            );
            expectAtMostOneOutstandingDelivery(secondJoined);
            yield* waitForContinuationOffers(fanoutParentThreadId, fanoutRun.id, [
              secondFanoutDelivery,
            ]);
            yield* dispatchFanoutDelivery("second", secondFanoutDelivery);
            yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) => deliveryRunStatus(projection, secondFanoutDelivery) === "running",
            );

            yield* finishFanoutChildren(duringSecond);
            const pendingDuringSecond = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                deliveryStates(projection, duringSecond).every((state) => state === "pending"),
            );
            expectAtMostOneOutstandingDelivery(pendingDuringSecond);

            deliveryTerminalGates.delete(fanoutParentThreadId);
            yield* Deferred.succeed(secondFanoutDeliveryGate, undefined);
            const thirdReserved = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                deliveryRunStatus(projection, secondFanoutDelivery) === "completed" &&
                fanoutDelivery(projection)?.generation === secondFanoutDelivery.generation + 1,
            );
            const thirdFanoutDelivery = fanoutDelivery(thirdReserved);
            if (thirdFanoutDelivery === null) {
              return yield* Effect.die(new Error("Third fan-out delivery missing."));
            }
            expect(sortedIds(thirdFanoutDelivery.taskIds)).toEqual(idsOf(duringSecond));
            yield* waitForContinuationOffers(fanoutParentThreadId, fanoutRun.id, [
              thirdFanoutDelivery,
            ]);
            yield* dispatchFanoutDelivery("third", thirdFanoutDelivery);
            const fanoutDrained = yield* waitForProjection(
              orchestrator,
              fanoutParentThreadId,
              (projection) =>
                deliveryRunStatus(projection, thirdFanoutDelivery) === "completed" &&
                fanoutDelivery(projection) === null,
            );
            expect(deliveryStates(fanoutDrained, fanoutTasks)).toEqual(
              fanoutTasks.map(() => "delivered"),
            );
            expect(
              fanoutTasks.map(
                (task) =>
                  fanoutDrained.subagents.find((candidate) => candidate.id === task.id)?.status,
              ),
            ).toEqual(fanoutTasks.map(() => "interrupted"));
            const drainedDeliveryRuns = fanoutDeliveryRuns(fanoutDrained);
            expect(drainedDeliveryRuns.map((run) => run.status)).toEqual([
              "completed",
              "completed",
              "completed",
            ]);
            const deliveredTaskIds = drainedDeliveryRuns.flatMap(
              (run) =>
                fanoutDrained.messages.find((message) => message.id === run.userMessageId)
                  ?.delegatedCompletion?.taskIds ?? [],
            );
            expect(sortedIds(deliveredTaskIds)).toEqual(idsOf(fanoutTasks));
            const offeredDeliveries = new Set(
              continuationDeliveriesFor(
                yield* SubscriptionRef.get(continuationOffers),
                fanoutParentThreadId,
                fanoutRun.id,
              ).map((delivery) => delivery.messageId),
            );
            expect(offeredDeliveries).toEqual(
              new Set([
                firstFanoutDelivery.messageId,
                secondFanoutDelivery.messageId,
                thirdFanoutDelivery.messageId,
              ]),
            );
          });
          yield* { mcp, late, fanout }[scenario].pipe(Effect.provide(layerTest));
        }),
      );
    return run;
  };

  it.live(
    "delegates cross-provider tasks, polls and cancels children, and creates ordinary threads",
    delegationScenario("mcp"),
  );
  it.live(
    "reserves successor deliveries and honors queue removal after late completions",
    delegationScenario("late"),
  );
  it.live(
    "coalesces fan-out completions into successive delivery generations",
    delegationScenario("fanout"),
  );

  it.live.each([
    { label: "distinct", result: queuedFollowupResult, latestSummary: queuedFollowupResult },
    { label: "partial", result: partialFollowupResult, latestSummary: partialFollowupResult },
    { label: "identical", result: delegatedResult, latestSummary: null },
    { label: "emoji", result: "😀", latestSummary: "😀" },
    { label: "long", result: longFollowupResult, latestSummary: longFollowupResult },
  ])("reports $label child results", ({ result, latestSummary }) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("delegated-task-status");
      const rawTranscript = yield* readDelegatedTaskStatusTranscript(result);
      const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
        materializeReplayTranscriptWorkspace(rawTranscript, cwd),
      );
      const layerOrchestrator = ProviderReplayHarness.layerProviderReplay(
        {
          name: "delegated-task-status/codex",
          transcript,
          commands: [],
          runtimePolicyOverride: { cwd },
        },
        CodexOrchestratorReplayHarness,
        { projectServiceLayer: layerFixtureProject(cwd) },
      );
      // SQL spans carry no bound parameters, so this records which thread each tool read.

      const threadRecordReads: Array<{
        readonly threadId: ThreadId;
        readonly fields: ReadonlyArray<string>;
      }> = [];
      const layerOrchestration = Layer.merge(
        layerOrchestrator,
        Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.gen(function* () {
            const service = yield* ThreadManagementService.ThreadManagementService;
            return ThreadManagementService.ThreadManagementService.of({
              ...service,
              getThreadRecords: (threadId, fields, filter) =>
                Effect.sync(() => threadRecordReads.push({ threadId, fields })).pipe(
                  Effect.andThen(service.getThreadRecords(threadId, fields, filter)),
                ),
            });
          }),
        ).pipe(
          Layer.provide(
            ThreadManagementService.layer.pipe(
              Layer.provide(layerOrchestrator),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              ),
            ),
          ),
        ),
      );
      const layerProviderRegistry = ProviderRegistryMock.layer([
        makeProviderSnapshot({
          instanceId: codexInstanceId,
          driver: ProviderDriverKind.make("codex"),
          model: codexModel,
        }),
      ]);
      const layerTest = layerOrchestratorToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(layerOrchestration),
        Layer.provide(
          CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(transcript).pipe(
            Layer.provide(McpProviderSessions.layer),
          ),
        ),
        Layer.provide(layerProviderRegistry),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerUnusedScheduledTaskStub),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
        Layer.provide(layerFixtureProject(cwd)),
        Layer.provideMerge(
          SecretRequests.layer.pipe(
            Layer.provide(layerMemorySecretStore),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
            Layer.provide(layerOrchestration),
          ),
        ),
        Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const server = yield* McpServer.McpServer;
        const parentCreate = yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:mcp-replay-parent:create"),
          threadId: parentThreadId,
          projectId,
          title: "MCP replay parent",
          modelSelection: codexSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:mcp-replay-parent:start"),
          threadId: parentThreadId,
          messageId: MessageId.make("message:mcp-replay-parent:start"),
          text: parentPrompt,
          attachments: [],
          modelSelection: codexSelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: parentCreate.sequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-turn.updated" &&
                stored.event.payload.status === "running",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Parent provider turn did not start."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const invocation: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("environment:mcp-replay"),
          requestNamespace: "mcp-provider-session-replay-parent",
          thread: {
            threadId: parentThreadId,
            providerSessionId: "mcp-provider-session-replay-parent",
            providerInstanceId: codexInstanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const invoke = (name: string, args: Record<string, unknown>, scope = invocation) =>
          server
            .callTool({ name, arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

        const delegationStartSequence = yield* orchestrator.getThreadEventSequence(parentThreadId);
        const delegatedCall = yield* invoke("delegate_task", {
          task: delegatedPrompt,
          target: {
            providerInstanceId: codexInstanceId,
            model: codexModel,
          },
          mode: "async",
          clientRequestId: "delegate-codex-replay-1",
        });
        const delegatedStart = yield* decodeDelegateTaskResult(
          delegatedCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(delegatedStart.childRunId).not.toBeNull();
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: delegationStartSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "context-transfer.created" &&
                stored.event.payload.type === "subagent_result" &&
                stored.event.payload.sourceThreadId === delegatedStart.childThreadId &&
                stored.event.payload.sourcePoint.runId === delegatedStart.childRunId,
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Delegated result transfer was not created."),
                onSome: () => Effect.void,
              }),
            ),
          );
        const delegatedStatusCall = yield* invoke("task_status", {
          taskId: delegatedStart.taskId,
        });
        const delegated = yield* decodeDelegateTaskResult(
          delegatedStatusCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(delegated).toMatchObject({
          status: "completed",
          summary: delegatedResult,
          providerInstanceId: codexInstanceId,
          hasPendingChildRuns: false,
          latestTerminalRunId: delegated.childRunId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: null,
          latestTerminalResultContextTransferId: null,
        });
        expect(delegated.resultContextTransferId).not.toBeNull();

        const delegatedChild = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        expect(delegatedChild.thread.lineage.relationshipToParent).toBe("subagent");
        expect(isProviderNativeSubagentThread(delegatedChild.thread)).toBe(false);
        const followupStartSequence = yield* orchestrator.getThreadEventSequence(
          localChild(delegated.childThreadId),
        );
        const runningFollowupCall = yield* invoke("t3_thread_send", {
          threadId: localChild(delegated.childThreadId),
          message: cancellationPrompt,
          clientRequestId: "delegated-child-replay-running-1",
        });
        const runningFollowup = yield* decodeThreadSendResult(
          runningFollowupCall.structuredContent,
        ).pipe(Effect.orDie);
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: localChild(delegated.childThreadId),
            afterSequence: followupStartSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-turn.updated" &&
                stored.event.payload.status === "running",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Follow-up provider turn did not start."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const queuedFollowupCall = yield* invoke("t3_thread_send", {
          threadId: localChild(delegated.childThreadId),
          message: queuedFollowupPrompt,
          mode: "queue",
          clientRequestId: "delegated-child-replay-queued-1",
        });
        const queuedFollowup = yield* decodeThreadSendResult(
          queuedFollowupCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(queuedFollowup).toMatchObject({
          status: "queued",
          delivery: "queued",
        });

        const pendingProjection = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        const followupTasks = (yield* orchestrator.getThreadProjection(
          parentThreadId,
        )).subagents.filter(
          (task) => task.childThreadId === delegated.childThreadId && task.id !== delegated.taskId,
        );
        expect(followupTasks).toHaveLength(2);
        expect(followupTasks.every((task) => task.result === null)).toBe(true);
        expect(followupTasks.map((task) => task.id)).toEqual([
          runningFollowup.taskId,
          queuedFollowup.taskId,
        ]);
        expect(pendingProjection.runs.find((run) => run.id === delegated.childRunId)?.status).toBe(
          "completed",
        );
        expect(pendingProjection.runs.find((run) => run.id === runningFollowup.runId)?.status).toBe(
          "running",
        );
        expect(pendingProjection.runs.find((run) => run.id === queuedFollowup.runId)?.status).toBe(
          "queued",
        );
        expect(
          (yield* orchestrator.getThreadProjection(parentThreadId)).runs.some(
            (run) => run.status === "running",
          ),
        ).toBe(true);

        const pendingStatusCall = yield* invoke("task_status", {
          taskId: delegated.taskId,
        });
        const pendingStatus = yield* decodeDelegateTaskResult(
          pendingStatusCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(pendingStatus).toMatchObject({
          childRunId: delegated.childRunId,
          status: "completed",
          summary: delegatedResult,
          resultContextTransferId: delegated.resultContextTransferId,
          hasPendingChildRuns: true,
          latestTerminalRunId: delegated.childRunId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: null,
          latestTerminalResultContextTransferId: null,
        });

        const finalSequence = yield* orchestrator.getThreadEventSequence(
          localChild(delegated.childThreadId),
        );
        const interruptCall = yield* invoke("t3_thread_interrupt", {
          threadId: localChild(delegated.childThreadId),
          runId: runningFollowup.runId,
          reason: "Allow the queued replay follow-up to run.",
          clientRequestId: "interrupt-delegated-child-replay-1",
        });
        const interrupt = yield* decodeThreadInterruptResult(interruptCall.structuredContent).pipe(
          Effect.orDie,
        );
        expect(interrupt).toMatchObject({
          runId: runningFollowup.runId,
          status: "interrupt_requested",
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: localChild(delegated.childThreadId),
            afterSequence: finalSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "run.updated" &&
                stored.event.payload.id === queuedFollowup.runId &&
                stored.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Queued follow-up did not complete."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const finalProjection = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        expect(finalProjection.runs.find((run) => run.id === runningFollowup.runId)?.status).toBe(
          "interrupted",
        );
        expect(finalProjection.runs.find((run) => run.id === queuedFollowup.runId)?.status).toBe(
          "completed",
        );
        expect(
          finalProjection.turnItems.find(
            (item) => item.runId === runningFollowup.runId && item.type === "run_interrupt_result",
          ),
        ).toMatchObject({
          message: "Stopped by an agent: Allow the queued replay follow-up to run.",
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: finalSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.id === followupTasks[1]!.id &&
                stored.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Follow-up task did not settle."),
                onSome: () => Effect.void,
              }),
            ),
          );
        const finishedParent = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[0]!.id)?.status,
        ).toBe("interrupted");
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[1]!.id),
        ).toMatchObject({
          status: "completed",
          result,
        });
        expect(
          finishedParent.contextTransfers.filter(
            (transfer) =>
              transfer.type === "subagent_result" &&
              transfer.sourceThreadId === delegated.childThreadId,
          ),
        ).toHaveLength(3);
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[1]!.id)
            ?.completionDelivery?.state,
        ).toBe("claimed");
        const finalStatusCall = yield* invoke("task_status", {
          taskId: delegated.taskId,
        });
        const finalStatus = yield* decodeDelegateTaskResult(finalStatusCall.structuredContent).pipe(
          Effect.orDie,
        );
        expect(finalStatus).toMatchObject({
          childRunId: delegated.childRunId,
          status: "completed",
          summary: delegatedResult,
          resultContextTransferId: delegated.resultContextTransferId,
          hasPendingChildRuns: false,
          latestTerminalRunId: queuedFollowup.runId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: latestSummary,
        });
        const followupTransfer = finishedParent.contextTransfers.find(
          (transfer) =>
            transfer.type === "subagent_result" &&
            transfer.sourcePoint.runId === queuedFollowup.runId,
        );
        expect(followupTransfer).toBeDefined();
        expect(finalStatus.latestTerminalResultContextTransferId).toBe(followupTransfer?.id);
        expect(finalStatus.latestTerminalResultContextTransferId).not.toBe(
          delegated.resultContextTransferId,
        );
        const transferReads: Array<string> = [];
        const messageReads: Array<string> = [];
        const runReads: Array<string> = [];
        const projectionTableReads: Array<string> = [];
        const acknowledgementReads: Array<string> = [];
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (endTime, exit) => {
              end(endTime, exit);
              const query = span.attributes.get("db.query.text");
              if (typeof query !== "string") return;
              let parent = Option.getOrUndefined(span.parent);
              while (parent?._tag === "Span") {
                if (
                  parent.name === "Orchestrator.dispatchDelegatedTaskCompletionDeliveryResolution"
                ) {
                  acknowledgementReads.push(query);
                  break;
                }
                parent = Option.getOrUndefined(parent.parent);
              }
              for (const [, table] of query.matchAll(/FROM orchestration_v2_projection_(\w+)/gi)) {
                projectionTableReads.push(table!);
              }
              if (/SELECT[\s\S]*FROM orchestration_v2_projection_context_transfers/i.test(query)) {
                transferReads.push(query);
              }
              if (/SELECT\s+payload_json\s+FROM orchestration_v2_projection_runs/i.test(query)) {
                runReads.push(query);
              }
              if (
                /SELECT\s+payload_json\s+FROM orchestration_v2_projection_messages/i.test(query)
              ) {
                messageReads.push(query);
              }
            };
            return span;
          },
        });
        const wait = yield* invoke(
          "t3_thread_wait",
          { threadId: delegated.childThreadId, runId: queuedFollowup.runId },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(wait.isError).not.toBe(true);
        const expectedWait = {
          threadId: delegated.childThreadId,
          runId: queuedFollowup.runId,
          status: "completed",
          timedOut: false,
        };
        expect(wait.structuredContent).toEqual(expectedWait);
        expect(messageReads).toEqual([]);
        expect(transferReads).toHaveLength(0);
        const settledWait = yield* invoke(
          "t3_thread_wait",
          {
            threadId: delegated.childThreadId,
            runId: queuedFollowup.runId,
            untilDelegatedWorkSettled: true,
          },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(settledWait.isError).not.toBe(true);
        expect(settledWait.structuredContent).toMatchObject({
          ...expectedWait,
          resultRun: { runId: queuedFollowup.runId, status: "completed" },
        });
        expect(messageReads.length).toBeGreaterThan(0);
        expect(
          messageReads.filter((query) => query.includes("$.notification.source.kind")),
        ).toHaveLength(1);
        // The orchestrator's restart-continuation guard still reads its own records.

        expect(
          messageReads.filter((query) => !query.includes("$.notification.source.kind")),
        ).toHaveLength(1);
        const parentlessRead = yield* invoke(
          "t3_thread_read",
          {
            threadId: delegated.childThreadId,
            limit: 100,
            maxCharsPerItem: result === "😀" ? 1 : 50_000,
          },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(parentlessRead.isError).not.toBe(true);
        expect(transferReads).toHaveLength(0);
        const afterParentlessRead = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          afterParentlessRead.subagents.find((task) => task.id === queuedFollowup.taskId)
            ?.completionDelivery?.state,
        ).toBe("claimed");

        const read = yield* invoke("t3_thread_read", {
          threadId: delegated.childThreadId,
          limit: 100,
          ...(result === "😀" ? { maxCharsPerItem: 1 } : {}),
        }).pipe(Effect.withTracer(tracer));
        expect(read.isError).not.toBe(true);
        expect(transferReads.length).toBeGreaterThan(0);
        const firstPage = yield* decodeThreadRead(read.structuredContent);
        const finalItem = firstPage.items.find((item) => item.text === result.slice(0, 500));
        expect(finalItem).toBeDefined();
        if (result.length > 500) {
          yield* invoke("t3_thread_read", {
            threadId: delegated.childThreadId,
            itemId: finalItem!.itemId,
            textOffset: result.length,
          });
        } else {
          expect(read.structuredContent).toEqual(parentlessRead.structuredContent);
        }
        let text = finalItem!.text ?? "";
        let nextTextOffset = finalItem?.nextTextOffset ?? null;
        while (nextTextOffset !== null) {
          const beforeContinuation = yield* orchestrator.getThreadProjection(parentThreadId);
          expect(
            beforeContinuation.subagents.find((task) => task.id === queuedFollowup.taskId)
              ?.completionDelivery?.state,
          ).toBe("claimed");
          const continuation = yield* invoke("t3_thread_read", {
            threadId: delegated.childThreadId,
            itemId: finalItem!.itemId,
            textOffset: nextTextOffset,
            maxCharsPerItem: 50_000,
          }).pipe(Effect.withTracer(tracer));
          const nextPage = yield* decodeThreadRead(continuation.structuredContent);
          text += nextPage.items[0]?.text ?? "";
          nextTextOffset = nextPage.items[0]?.nextTextOffset ?? null;
        }
        expect(text).toBe(result);
        // The acknowledgement reads the task and its spawning run by id, not the parent's history.

        expect(acknowledgementReads.length).toBeGreaterThan(0);
        expect(
          acknowledgementReads.filter(
            (query) =>
              /FROM orchestration_v2_projection_(nodes|run_attempts)\b/.test(query) ||
              (/FROM orchestration_v2_projection_runs\b/.test(query) &&
                !query.includes("AND run_id IN")) ||
              (/FROM orchestration_v2_projection_subagents\b/.test(query) &&
                !query.includes("AND subagent_id IN")),
          ),
        ).toEqual([]);
        const afterRead = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          afterRead.subagents.find((task) => task.id === queuedFollowup.taskId)?.completionDelivery
            ?.state,
        ).toBe("acknowledged");

        const messageReadsBeforeCapabilities = messageReads.length;
        const tableReadsBeforeCapabilities = projectionTableReads.length;
        const capabilities = yield* invoke("orchestrator_capabilities", {}).pipe(
          Effect.withTracer(tracer),
        );
        expect(capabilities.isError).not.toBe(true);
        expect(messageReads).toHaveLength(messageReadsBeforeCapabilities);
        // The caller check reads only the thread row, never its history.

        expect(new Set(projectionTableReads.slice(tableReadsBeforeCapabilities))).toEqual(
          new Set(["threads"]),
        );
        const runReadsBeforeStatus = runReads.length;
        const transferReadsBeforeStatus = transferReads.length;
        const threadRecordReadsBeforeStatus = threadRecordReads.length;
        const statusAgain = yield* invoke("task_status", { taskId: delegated.taskId }).pipe(
          Effect.withTracer(tracer),
        );
        expect(statusAgain.isError).not.toBe(true);
        // A task wait reads result transfers and runs from the child; the parent's stay unread.

        expect(runReads).toHaveLength(runReadsBeforeStatus + 1);
        expect(transferReads).toHaveLength(transferReadsBeforeStatus + 1);
        expect(
          threadRecordReads
            .slice(threadRecordReadsBeforeStatus)
            .filter(({ fields }) => fields.includes("runs") || fields.includes("contextTransfers"))
            .map(({ threadId }) => threadId),
        ).toEqual([delegated.childThreadId]);
      }).pipe(Effect.provide(layerTest));
    }),
  );
});
