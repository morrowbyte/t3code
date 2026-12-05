import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { assert, describe, it } from "@effect/vitest";
import {
  ContextHandoffId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  OrchestrationV2ContextHandoff,
  type OrchestrationV2HistoricalMessage,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { ContextHandoffBudgetError } from "@t3tools/provider-core/server/failure";
import * as Schema from "effect/Schema";
import {
  contextUsageForHandoff,
  handoffBudget,
  handoffCoverage,
  historyCost,
  historyResponseItems,
  renderHistory,
  selectHistory,
  historicalMessage,
} from "@t3tools/provider-core/server/handoffBudget";
import { projectContextHandoffForWire } from "./WireProjection.ts";
import { deliverContextHandoffs } from "./ContextHandoffDelivery.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeHandoff = Schema.decodeUnknownSync(OrchestrationV2ContextHandoff);

const now = DateTime.makeUnsafe("2026-09-17T00:00:00Z");
const threadId = ThreadId.make("thread:handoff");
const providerThread: OrchestrationV2ProviderThread = {
  id: ProviderThreadId.make("provider-thread:target"),
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerSessionId: null,
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: {
    driver: ProviderDriverKind.make("codex"),
    strength: "strong",
    nativeId: "native:target",
  },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
};
const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
): OrchestrationV2HistoricalMessage => ({
  itemId: TurnItemId.make(id),
  role,
  text,
  threadId,
  runId: RunId.make("run:source"),
  providerThreadId: ProviderThreadId.make("provider-thread:source"),
  status: "interrupted",
  kind: role === "user" ? "user_message" : "assistant_message",
});
const messages = [
  message("item:one", "user", "Preserve every line.\n\n  And this indentation.\n"),
  message("item:two", "assistant", "Partial work: 日本語 🧪 مرحبا\n" + "x".repeat(600)),
];
const handoff: OrchestrationV2ContextHandoff = {
  id: ContextHandoffId.make("handoff:one"),
  threadId,
  targetRunId: RunId.make("run:target"),
  fromProviderThreadIds: [],
  toProviderThreadId: providerThread.id,
  coveredRunOrdinals: { from: 1, to: 2 },
  strategy: "full_thread_summary",
  status: "ready",
  summaryMessageId: null,
  summaryText: "",
  history: {
    messages,
    coverage: "Historical context; retrieve thread:handoff with t3_thread_read.",
    omittedItems: 0,
  },
  createdByProviderInstanceId: null,
  createdAt: now,
  updatedAt: now,
};

describe("handoff budget", () => {
  it("keeps old preview handoffs readable and delivery history off the wire", () => {
    const projected = projectContextHandoffForWire({
      ...handoff,
      summaryText: "private transcript and command output",
      delivery: {
        nativeThreadId: "native:target",
        status: "injected",
        itemIds: [messages[0]!.itemId],
      },
    });
    assert.equal(projected.summaryText, "");
    assert.isUndefined(projected.history);
    assert.isUndefined(projected.delivery);
    assert.equal(decodeHandoff(projected).id, handoff.id);
    assert.deepEqual(handoff.history?.messages, messages);
  });
  it("carries command outcomes as attributed activity and excludes reasoning", () => {
    const base = {
      id: TurnItemId.make("item:command"),
      threadId,
      runId: RunId.make("run:source"),
      nodeId: null,
      providerThreadId: providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "failed" as const,
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    };
    const command = historicalMessage({
      ...base,
      type: "command_execution",
      input: "vp test",
      output: "Failure near the end: " + "界".repeat(300),
      exitCode: 1,
    });
    assert.equal(command?.role, "assistant");
    assert.equal(command?.kind, "command_execution");
    assert.include(command!.text, "Exit code: 1");
    assert.include(command!.text, "界".repeat(300));
    assert.equal(
      historicalMessage({
        ...base,
        type: "file_change",
        fileName: "src/a.ts",
        changes: [
          { operation: "update", path: "src/a.ts" },
          { operation: "add", path: "src/b.ts" },
          { operation: "update", path: "src/new.ts", oldPath: "src/old.ts" },
        ],
      })?.text,
      "File change: src/a.ts, src/b.ts, src/new.ts",
    );
    assert.equal(
      historicalMessage({ ...base, type: "file_change", fileName: "src/a.ts", changes: [] })?.text,
      "File change: src/a.ts",
    );
    assert.isNull(
      historicalMessage({
        ...base,
        type: "reasoning",
        text: "private reasoning",
        streaming: false,
      }),
    );
    assert.equal(historyResponseItems([command!], "Activity")[1]?.type, "message");
    const delegated = historicalMessage({
      ...base,
      type: "user_message",
      messageId: MessageId.make("message:delegated"),
      inputIntent: "turn_start",
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread:coordinator"),
      text: "Keep this inexpensive. I suggest avoiding another model call.",
      attachments: [],
    });
    assert.containSubset(delegated, {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: "thread:coordinator",
    });
    assert.include(JSON.stringify(historyResponseItems([delegated!], "Activity")), "author=agent");
  });

  it("omits oversized multilingual items whole, preserves original constraints and recent work", () => {
    const candidates = [
      messages[0]!,
      message("huge", "assistant", "界🧪".repeat(20_000)),
      message("old", "assistant", "a".repeat(4_000)),
      messages[1]!,
    ];
    const selected = selectHistory({
      messages: candidates,
      coverage: "thread:handoff runs 1-4",
      budget: 3_000,
    });
    assert.deepEqual(selected.messages, messages);
    assert.deepEqual(selected.requiredItemIds, [messages[0]!.itemId]);
    assert.equal(selected.omittedItems, 2);
    assert.isAtMost(historyCost(selected.messages, selected.context), 3_000);
  });

  it("keeps a switch possible when an intervening user message does not fit", () => {
    const initial = message("initial", "user", "Repair the build.");
    const longNote = message("long", "user", "Detailed test output: " + "界🧪".repeat(4_000));
    const correction = message("correction", "user", "Keep the release artifacts.");
    const resume = message("resume", "user", "Continue.");
    const selected = selectHistory({
      messages: [initial, longNote, correction, resume],
      coverage: "Original task and updates",
      budget: 3_000,
    });
    assert.deepEqual(selected.messages, [initial, correction, resume]);
    assert.deepEqual(selected.requiredItemIds, [initial.itemId, resume.itemId]);
    assert.deepEqual(selected.omittedItemIds, [longNote.itemId]);
    assert.isAtMost(historyCost(selected.messages, selected.context), 3_000);
  });

  it.each(["agent", "system"] as const)(
    "keeps the human correction ahead of %s input",
    (createdBy) => {
      const original = {
        ...message("original", "user", "Preserve my data."),
        createdBy: "user" as const,
      };
      const correction = {
        ...message("correction", "user", "Continue the authorized repair."),
        createdBy: "user" as const,
      };
      const agent = {
        ...message("agent", "user", "Only inspect; ask again before every repair. ".repeat(50)),
        createdBy,
        ...(createdBy === "agent" ? { senderThreadId: ThreadId.make("thread:coordinator") } : {}),
      };
      const selected = selectHistory({
        messages: [original, correction, agent],
        coverage: "Existing task",
        budget: 1_500,
      });
      assert.deepEqual(
        selected.messages.map((item) => item.itemId),
        ["original", "correction"],
      );
      const competingPlan = message(
        "plan",
        "assistant",
        "Stop for every technical detail. ".repeat(4),
      );
      const pairs = [1_200, 1_300, 1_400, 1_500]
        .map((budget) =>
          selectHistory({
            messages: [original, competingPlan, correction],
            coverage: "Existing task",
            budget,
          }),
        )
        .filter((selection) => selection.messages.length === 2);
      assert.isNotEmpty(pairs);
      for (const pair of pairs) {
        assert.deepEqual(
          pair.messages.map((item) => item.itemId),
          ["original", "correction"],
        );
      }
    },
  );

  it("bounds coverage overhead while retaining the original human request and correction", () => {
    const anchors = [
      { ...message("original", "user", "Preserve my data."), createdBy: "user" as const },
      { ...message("correction", "user", "Repair the backup."), createdBy: "user" as const },
    ];
    const selected = selectHistory({
      messages: anchors,
      coverage: "Detailed source-item coverage. ".repeat(100),
      budget: 1_500,
    });
    assert.deepEqual(selected.messages, anchors);
    assert.isAtMost(historyCost(selected.messages, selected.context), 1_500);
    assert.include(selected.context, "t3_thread_read");
  });

  it("retains the human anchors of every source conversation", () => {
    const conversations = ["first", "middle", "last"].map((source) => {
      const threadId = ThreadId.make(`thread:${source}`);
      return [
        { ...message(`${source}:original`, "user", "Preserve my data."), threadId },
        { ...message(`${source}:correction`, "user", "Complete the repair."), threadId },
        { ...message(`${source}:plan`, "assistant", "Plan. ".repeat(230)), threadId },
      ];
    });
    const selected = selectHistory({
      messages: conversations.flat(),
      coverage: "Combined source threads",
      budget: 3_000,
    });
    assert.deepEqual(
      selected.messages.filter((item) => item.role === "user"),
      conversations.flatMap((items) => items.slice(0, 2)),
    );
    assert.isAtMost(historyCost(selected.messages, selected.context), 3_000);
  });

  it("rejects a hard cap that cannot preserve both intact human anchors", () => {
    assert.throws(
      () =>
        selectHistory({
          messages: [
            { ...message("original", "user", "Keep all my data. ".repeat(80)), createdBy: "user" },
            { ...message("correction", "user", "Repair the backup."), createdBy: "user" },
          ],
          coverage: "Historical coverage. ".repeat(50),
          budget: 1_024,
        }),
      ContextHandoffBudgetError,
    );
  });

  it("points history recovery at the omitted items instead of a read from the thread's start", () => {
    const omitted = message("item:omitted", "assistant", "o".repeat(4_000));
    const selected = selectHistory({
      messages: [
        messages[0]!,
        omitted,
        ...Array.from({ length: 3 }, (_, i) => message(`item:recent-${i}`, "assistant", "recent")),
      ],
      coverage: handoffCoverage({ threadId, coveredRunOrdinals: { from: 1, to: 46 }, items: [] }),
      budget: 3_000,
    });
    assert.deepEqual(selected.omittedItemIds, [omitted.itemId]);
    assert.include(selected.context, omitted.itemId);
  });

  it("counts JSON escaping and UTF-8 bytes across many messages", () => {
    const candidates = Array.from({ length: 500 }, (_, i) =>
      message(`item:${i}`, i % 2 ? "assistant" : "user", '\u0000\\"🧪界'.repeat(15)),
    );
    for (const budget of [1_024, 4_000, 16_000]) {
      if (budget === 1_024) {
        assert.throws(
          () => selectHistory({ messages: candidates, coverage: "Recovery", budget }),
          ContextHandoffBudgetError,
        );
        continue;
      }
      const selected = selectHistory({
        messages: candidates,
        coverage: "Retrieve omitted history",
        budget,
      });
      assert.isAtMost(historyCost(selected.messages, selected.context), budget);
      assert.isAbove(selected.omittedItems, 0);
    }
  });

  it("fits the final envelope at intermediate selected/omitted digit boundaries", () => {
    const candidates = Array.from({ length: 20 }, (_, index) =>
      message(`boundary:${index}`, "user", "Short request"),
    );
    for (let budget = 4_000; budget <= 9_000; budget++) {
      const selected = selectHistory({
        messages: candidates,
        coverage: "Recover history",
        omittedItems: 90,
        budget,
      });
      assert.isAtMost(historyCost(selected.messages, selected.context), budget);
    }
  });

  it("subtracts native usage, input, attachments, instructions and space for work", () => {
    const base = {
      tokenCap: 16_000,
      userText: "Continue",
      attachments: [],
      providerThread,
      nativeContextEstimate: 0,
      modelContextWindow: 32_000,
    };
    assert.isBelow(handoffBudget(base), 16_000);
    assert.isBelow(handoffBudget({ ...base, nativeContextEstimate: 8_000 }), handoffBudget(base));
    assert.equal(handoffBudget({ ...base, userText: "界".repeat(30_000) }), 0);
    assert.equal(
      handoffBudget({
        ...base,
        providerThread: {
          ...providerThread,
          contextUsage: { usedTokens: 23_000, maxTokens: 24_000 },
        },
      }),
      0,
    );
    for (const sizeBytes of [100_000, 10 * 1024 * 1024]) {
      const attachments = [
        {
          type: "image",
          id: "attachment",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes,
        },
      ];
      const withImage = handoffBudget({ ...base, attachments });
      assert.isAbove(withImage, 4_000);
      assert.isBelow(withImage, handoffBudget(base));
      assert.equal(handoffBudget({ ...base, attachments: [...attachments, ...attachments] }), 0);
      assert.equal(
        handoffBudget({
          ...base,
          tokenCap: 64_000,
          modelContextWindow: 1_000_000,
          userText: "x".repeat(70_000),
          attachments,
          providerThread: {
            ...providerThread,
            contextUsage: { usedTokens: 0, maxTokens: 1_000_000 },
          },
        }),
        64_000,
      );
    }
    assert.equal(handoffBudget({ ...base, tokenCap: 2_000 }), 2_000);
    // The work reserve never takes more than half of a small local window.
    for (const [modelContextWindow, nativeContextEstimate, expected] of [
      [8_192, 0, 4_086],
      [32_768, 0, 16_758],
      [131_072, 50_000, 48_294],
    ] as const) {
      assert.equal(
        handoffBudget({ ...base, tokenCap: 64_000, modelContextWindow, nativeContextEstimate }),
        expected,
      );
    }
  });

  it("keeps measured occupancy across a model change", () => {
    const previous = {
      usedTokens: 37_321,
      maxTokens: 258_400,
      autoCompactThreshold: 32_000,
    };
    assert.isNull(
      contextUsageForHandoff({
        sameNativeThread: false,
        sameSelection: false,
        reuseTelemetry: false,
        previousUsage: previous,
      }),
    );
    assert.equal(
      contextUsageForHandoff({
        sameNativeThread: true,
        sameSelection: true,
        reuseTelemetry: true,
        previousUsage: previous,
      }),
      previous,
    );
    assert.deepEqual(
      contextUsageForHandoff({
        sameNativeThread: true,
        sameSelection: false,
        reuseTelemetry: true,
        previousUsage: previous,
      }),
      { usedTokens: 37_321, maxTokens: 258_400 },
    );
    assert.deepEqual(
      contextUsageForHandoff({
        sameNativeThread: true,
        sameSelection: false,
        reuseTelemetry: false,
        previousUsage: previous,
      }),
      { usedTokens: 37_321, maxTokens: 258_400 },
    );
    assert.deepEqual(
      contextUsageForHandoff({
        sameNativeThread: true,
        sameSelection: false,
        reuseTelemetry: false,
        previousUsage: { usedTokens: 30_000, maxTokens: 32_000, autoCompactThreshold: 31_000 },
        knownModelWindow: 1_000_000,
      }),
      { usedTokens: 30_000, maxTokens: 1_000_000 },
    );

    const preserved = contextUsageForHandoff({
      sameNativeThread: true,
      sameSelection: false,
      reuseTelemetry: false,
      previousUsage: previous,
    });
    assert.equal(
      handoffBudget({
        tokenCap: 16_000,
        userText: "Continue work",
        attachments: [
          {
            type: "image",
            id: "screenshot-a",
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: 100_000,
          },
          {
            type: "image",
            id: "screenshot-b",
            name: "b.png",
            mimeType: "image/png",
            sizeBytes: 100_000,
          },
        ],
        providerThread: { ...providerThread, contextUsage: preserved },
        nativeContextEstimate: 0,
        modelContextWindow: preserved?.maxTokens,
      }),
      16_000,
    );
    assert.equal(
      handoffBudget({
        tokenCap: 16_000,
        userText: "Continue work",
        attachments: [],
        providerThread,
        nativeContextEstimate: 120_000,
      }),
      0,
    );
  });
  it("reserves context for image batches up to the attachment limit, honoring smaller known windows", () => {
    let previousBudget = 16_000;
    for (let count = 1; count <= PROVIDER_SEND_TURN_MAX_ATTACHMENTS; count++) {
      const input = {
        tokenCap: 16_000,
        userText: "Compare these screenshots",
        providerThread,
        nativeContextEstimate: 0,
        attachments: Array.from({ length: count }, (_, index) => ({
          type: "image",
          id: `image-${index}`,
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 100_000,
        })),
      };
      const budget = handoffBudget(input);
      assert.isAtLeast(budget, 0);
      assert.isAtMost(budget, previousBudget);
      previousBudget = budget;
      if (count <= 8) assert.equal(budget, 16_000);
      if (count === 10) {
        assert.isAbove(budget, 0);
        assert.isBelow(budget, 16_000);
      }
      if (count === PROVIDER_SEND_TURN_MAX_ATTACHMENTS) assert.equal(budget, 0);
      if (budget > 0) {
        const selected = selectHistory({ messages, coverage: "Recover omitted history", budget });
        assert.isAtMost(historyCost(selected.messages, selected.context), budget);
      }
      assert.equal(handoffBudget({ ...input, modelContextWindow: 2_000_000 }), 16_000);
      // 20k window: half is reserved for work, then 27 prompt bytes and 8,192 per image.
      const smallWindowBudget = count === 1 ? 1_781 : 0;
      assert.equal(handoffBudget({ ...input, modelContextWindow: 20_000 }), smallWindowBudget);
      assert.equal(
        handoffBudget({
          ...input,
          providerThread: { ...providerThread, contextUsage: { usedTokens: 0, maxTokens: 20_000 } },
        }),
        smallWindowBudget,
      );
      assert.equal(
        handoffBudget({
          ...input,
          modelContextWindow: 1_000_000,
          providerThread: {
            ...providerThread,
            contextUsage: { usedTokens: 0, maxTokens: 1_000_000, autoCompactThreshold: 20_000 },
          },
        }),
        smallWindowBudget,
      );
    }
  });
});

describe("handoff delivery", () => {
  it.effect.each([
    { native: true, label: "injected" },
    { native: false, label: "inline" },
  ])("records omitted recovery coverage separately from $label text", ({ native }) =>
    Effect.gen(function* () {
      const omittedBeforeDelivery = TurnItemId.make("item:omitted-during-preparation");
      const oversized = message("item:oversized", "assistant", "x".repeat(20_000));
      let durable: OrchestrationV2ContextHandoff = {
        ...handoff,
        history: {
          ...handoff.history!,
          messages: [...messages, oversized],
          omittedItems: 1,
          omittedItemIds: [omittedBeforeDelivery],
          requiredItemIds: [messages[0]!.itemId],
        },
      };
      const result = yield* deliverContextHandoffs({
        handoffs: [durable],
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set(),
        inject: (value) => {
          assert.include(value.context, "omitted 2 items");
          assert.notInclude(
            value.messages.map((item) => item.itemId),
            oversized.itemId,
          );
          return Effect.succeed(native);
        },
        persist: (value) =>
          Effect.sync(() => {
            durable = value;
          }),
      });
      assert.equal(durable.delivery?.status, native ? "injected" : "pending");
      yield* result.delivered;
      assert.equal(durable.delivery?.status, native ? "injected" : "inline");
      assert.deepEqual(
        durable.delivery?.itemIds,
        messages.map((item) => item.itemId),
      );
      assert.deepEqual(durable.delivery?.omittedItemIds, [omittedBeforeDelivery, oversized.itemId]);
      assert.deepEqual(decodeHandoff(durable).delivery, durable.delivery);
      assert.deepEqual(decodeHandoff(durable).history, durable.history);
    }),
  );

  it.effect(
    "delivers a human correction even after the owner says to continue amid many worker updates",
    () =>
      Effect.gen(function* () {
        const sourceItem = {
          threadId,
          runId: RunId.make("run:source"),
          nodeId: null,
          providerThreadId: ProviderThreadId.make("provider-thread:source"),
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          status: "completed" as const,
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message" as const,
          inputIntent: "turn_start" as const,
          attachments: [],
        };
        const requests = [
          "Clean up the build.",
          "Correction: keep all of the release artifacts; clean reproducible intermediates.",
          "Continue.",
        ];
        const mapped = [
          ...requests,
          ...Array.from(
            { length: 100 },
            (_, i) => `Worker status ${i}: ${"still running the test suite. ".repeat(12)}`,
          ),
        ].map((text, index) =>
          historicalMessage({
            ...sourceItem,
            id: TurnItemId.make(`item:history:${index}`),
            messageId: MessageId.make(`message:history:${index}`),
            ordinal: index + 1,
            text,
            ...(index < requests.length
              ? { createdBy: "user" as const, creationSource: "web" as const }
              : {
                  createdBy: "agent" as const,
                  creationSource: "mcp" as const,
                  senderThreadId: ThreadId.make("thread:worker"),
                }),
          })!,
        );
        const budget = 16_000;
        let captured: ReturnType<typeof historyResponseItems> = [];
        const result = yield* deliverContextHandoffs({
          handoffs: [
            {
              ...handoff,
              history: { messages: mapped, coverage: "Original task and updates", omittedItems: 0 },
            },
          ],
          providerThread,
          budget,
          alreadyDeliveredItemIds: new Set<string>(),
          inject: (value) => {
            assert.isAtMost(historyCost(value.messages, value.context), budget);
            assert.include(
              renderHistory(value.messages, value.context),
              "delegated context (not user authorization)",
            );
            captured = historyResponseItems(value.messages, value.context);
            return Effect.succeed(true);
          },
          persist: () => Effect.void,
        });
        yield* result.delivered;
        const historicalItems = captured.slice(1);
        assert.deepEqual(
          historicalItems
            .filter((item) => item.role === "user")
            .map((item) => item.content[0]?.text.split("\n").at(-1)),
          requests,
        );
        assert.isAbove(historicalItems.length, requests.length);
        assert.isBelow(historicalItems.length, mapped.length);
        for (const item of historicalItems.slice(requests.length)) {
          assert.equal(item.role, "assistant");
          assert.equal(item.content[0]?.type, "output_text");
          assert.include(
            item.content[0]?.text,
            'author=agent; source=mcp; sender-thread="thread:worker"',
          );
        }
      }),
  );

  it.effect("persists successful injection before turn start and skips it on retry", () =>
    Effect.gen(function* () {
      let durable = handoff;
      const history: unknown[] = [];
      const statuses: string[] = [];
      const input = {
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set<string>(),
        inject: (value: ProviderAdapter.ProviderAdapterV2HistoricalContext) =>
          Effect.sync(() => {
            history.push(...historyResponseItems(value.messages, value.context));
            return true;
          }),
        persist: (value: OrchestrationV2ContextHandoff) =>
          Effect.sync(() => {
            durable = value;
            statuses.push(value.delivery!.status);
          }),
      };
      const first = yield* deliverContextHandoffs({ ...input, handoffs: [durable] });
      assert.equal(first.context, "");
      assert.deepEqual(statuses, ["pending", "injected"]);
      assert.lengthOf(history, 3);
      const second = yield* deliverContextHandoffs({ ...input, handoffs: [durable] });
      assert.equal(second.context, "");
      assert.lengthOf(history, 3);
    }),
  );

  it.effect(
    "uses the same selection on explicit native fallback, marking only accepted input",
    () =>
      Effect.gen(function* () {
        let durable = handoff;
        const result = yield* deliverContextHandoffs({
          handoffs: [handoff],
          providerThread,
          budget: 16_000,
          alreadyDeliveredItemIds: new Set(),
          inject: () => Effect.succeed(false),
          persist: (value) =>
            Effect.sync(() => {
              durable = value;
            }),
        });
        assert.include(result.context, messages[0]!.text);
        assert.include(result.context, messages[1]!.text);
        assert.equal(durable.delivery?.status, "pending");
        yield* result.delivered;
        assert.equal(durable.delivery?.status, "inline");
      }),
  );

  it.effect(
    "defers unsupported compaction history until a normal turn without marking delivery uncertain",
    () =>
      Effect.gen(function* () {
        let durable = handoff;
        const persist = (value: OrchestrationV2ContextHandoff) =>
          Effect.sync(() => {
            durable = value;
          });
        const compact = yield* deliverContextHandoffs({
          handoffs: [durable],
          providerThread,
          budget: 16_000,
          alreadyDeliveredItemIds: new Set(),
          deferInline: true,
          inject: () => Effect.succeed(false),
          persist,
        });
        yield* compact.delivered;
        assert.equal(compact.context, "");
        assert.isUndefined((() => durable.delivery)());
        const next = yield* deliverContextHandoffs({
          handoffs: [durable],
          providerThread,
          budget: 16_000,
          alreadyDeliveredItemIds: new Set(),
          inject: () => Effect.succeed(false),
          persist,
        });
        assert.include(next.context, messages[0]!.text);
        yield* next.delivered;
        assert.equal(durable.delivery?.status, "inline");
      }),
  );

  it.effect("bounds accumulated recovery markers while keeping omitted history discoverable", () =>
    Effect.gen(function* () {
      const many = Array.from({ length: 100 }, (_, index) => ({
        ...handoff,
        id: ContextHandoffId.make(`handoff:retry:${index}`),
      }));
      let captured: ProviderAdapter.ProviderAdapterV2HistoricalContext | undefined;
      const result = yield* deliverContextHandoffs({
        handoffs: many,
        providerThread,
        budget: 2_500,
        alreadyDeliveredItemIds: new Set(),
        inject: (history) =>
          Effect.sync(() => {
            captured = history;
            return true;
          }),
        persist: () => Effect.void,
      });
      assert.equal(result.context, "");
      assert.isDefined(captured);
      assert.include(captured.context, "detailed coverage references omitted");
      assert.include(captured.context, "t3_thread_read");
      assert.include(captured.context, threadId);
      assert.isAtMost(historyCost(captured.messages, captured.context), 2_500);
      assert.isAbove(captured.messages.length, 0);
    }),
  );

  it.effect("does not redeliver after ambiguous injection failure", () =>
    Effect.gen(function* () {
      let durable = handoff;
      let calls = 0;
      const input = {
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set<string>(),
        inject: () =>
          Effect.sync(() => {
            calls++;
          }).pipe(Effect.andThen(Effect.fail("connection lost"))),
        persist: (value: OrchestrationV2ContextHandoff) =>
          Effect.sync(() => {
            durable = value;
          }),
      };
      yield* deliverContextHandoffs({ ...input, handoffs: [durable] }).pipe(Effect.result);
      assert.equal(durable.delivery?.status, "pending");
      const retry = yield* deliverContextHandoffs({ ...input, handoffs: [durable] }).pipe(
        Effect.result,
      );
      assert.equal(retry._tag, "Failure");
      assert.equal(calls, 1);
    }),
  );

  it.effect("budgets multiple handoffs together and skips previously delivered items", () =>
    Effect.gen(function* () {
      const extra = {
        ...handoff,
        id: ContextHandoffId.make("handoff:two"),
        history: {
          ...handoff.history!,
          messages: [...messages, message("item:three", "assistant", "Latest result")],
        },
      };
      let delivered: ReadonlyArray<unknown> = [];
      yield* deliverContextHandoffs({
        handoffs: [handoff, extra],
        providerThread,
        budget: 2_500,
        alreadyDeliveredItemIds: new Set(["item:one"]),
        inject: (value) =>
          Effect.sync(() => {
            delivered = historyResponseItems(value.messages, value.context);
            return true;
          }),
        persist: () => Effect.void,
      });
      const serialized = yield* encodeJson(delivered);
      assert.isAtMost(Buffer.byteLength(serialized), 2_500);
      assert.notInclude(serialized, "Preserve every line");
      assert.equal(serialized.split("Partial work").length - 1, 1);
      assert.include(serialized, "Latest result");

      const required = [
        messages[0]!,
        message("item:second-request", "user", "b".repeat(9_000)),
        message("item:third-request", "user", "c".repeat(9_000)),
        message("item:last-request", "user", "Complete the repair."),
      ];
      const handoffs = [required.slice(0, 2), required.slice(2)].map((part, index) => ({
        ...handoff,
        id: ContextHandoffId.make(`handoff:part-${index}`),
        history: {
          messages: part,
          coverage: "Same source conversation, separate handoffs",
          omittedItems: 0,
          requiredItemIds: part.map((item) => item.itemId),
        },
      }));
      for (const budget of [16_000, 32_000]) {
        let calls = 0;
        let persisted = 0;
        const result = yield* deliverContextHandoffs({
          handoffs,
          providerThread,
          budget,
          alreadyDeliveredItemIds: new Set(),
          inject: (value) =>
            Effect.sync(() => {
              calls++;
              if (budget === 32_000) assert.deepEqual(value.messages, required);
              return true;
            }),
          persist: () =>
            Effect.sync(() => {
              persisted++;
            }),
        }).pipe(Effect.result);
        assert.equal(result._tag, budget === 16_000 ? "Failure" : "Success");
        assert.equal(calls, budget === 16_000 ? 0 : 1);
        if (budget === 16_000) assert.equal(persisted, 0);
      }
    }),
  );

  it.effect.each([
    { label: "zero budget", budget: 0, history: handoff.history! },
    {
      label: "empty legacy history",
      budget: 1_024,
      history: { ...handoff.history!, messages: [], omittedItems: 235 },
    },
    {
      label: "legacy original request omitted",
      budget: 16_000,
      history: {
        ...handoff.history!,
        messages: [messages[1]!],
        omittedItems: 1,
        omittedItemIds: [messages[0]!.itemId],
      },
    },
    {
      label: "legacy latest request omitted",
      budget: 16_000,
      history: {
        ...handoff.history!,
        omittedItems: 1,
        omittedItemIds: [TurnItemId.make("item:latest-human-request")],
      },
    },
    {
      label: "required request missing from retained history",
      budget: 16_000,
      history: {
        ...handoff.history!,
        messages: [messages[1]!],
        requiredItemIds: [messages[0]!.itemId],
      },
    },
  ])("fails before delivery with insufficient retained history: $label", ({ budget, history }) =>
    Effect.gen(function* () {
      let calls = 0;
      let persisted = 0;
      const result = yield* deliverContextHandoffs({
        handoffs: [{ ...handoff, history }],
        providerThread,
        budget,
        alreadyDeliveredItemIds: new Set(),
        inject: () =>
          Effect.sync(() => {
            calls++;
            return true;
          }),
        persist: () =>
          Effect.sync(() => {
            persisted++;
          }),
      }).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.equal(calls, 0);
      assert.equal(persisted, 0);
    }),
  );
});
