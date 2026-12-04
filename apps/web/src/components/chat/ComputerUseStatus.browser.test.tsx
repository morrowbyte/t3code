import {
  EnvironmentId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { it, vi, expect } from "vite-plus/test";
import { fakeTimers, render } from "../../../test/render";
import type { TimelineEntry } from "../../session-logic";
import { ComputerUseStatus } from "./ComputerUseStatus";

const mocks = vi.hoisted(() => ({
  useEnvironment: vi.fn(() => ({ connection: { phase: "connected" } })),
  useTurnItemDetail: vi.fn(
    (
      _input: unknown,
    ): {
      data?: { item: OrchestrationV2TurnItem };
      error?: Error;
    } => ({}),
  ),
}));
vi.mock("../../state/environments", () => ({ useEnvironment: mocks.useEnvironment }));
vi.mock("../../state/queries", () => ({ useTurnItemDetail: mocks.useTurnItemDetail }));

const environmentId = EnvironmentId.make("fixture:computer");
const threadId = ThreadId.make("fixture:thread");
const runId = RunId.make("fixture:run");
const at = (seconds: number) =>
  DateTime.makeUnsafe(`2026-12-03T21:00:${String(seconds).padStart(2, "0")}Z`);

const capture = {
  id: TurnItemId.make("fixture:capture"),
  threadId,
  runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "running",
  title: null,
  startedAt: at(5),
  completedAt: null,
  updatedAt: at(8),
  type: "dynamic_tool",
  toolName: "weasel_desktop.desktop_observe",
  input: { include_image: true },
  toolSurface: "computer",
  toolSource: { key: "native-app:editor", name: "Fixture Editor", kind: "computer" },
} as const satisfies OrchestrationV2TurnItem;

function entry(item: OrchestrationV2TurnItem): TimelineEntry {
  const createdAt = DateTime.formatIso(item.updatedAt);
  return {
    id: item.id,
    kind: "work",
    createdAt,
    entry: {
      id: item.id,
      createdAt,
      label: "Desktop tool",
      tone: "tool",
      projectedItem: {
        position: item.ordinal,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
        answerCost: undefined,
      },
    },
  };
}

it("distinguishes capture, approval wait and a deliberate pause with an omitted receipt", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(DateTime.toEpochMillis(at(10)));
  const approval = {
    ...capture,
    id: TurnItemId.make("fixture:approval"),
    parentItemId: capture.id,
    ordinal: 2,
    type: "approval_request",
    requestId: RuntimeRequestId.make("fixture:request"),
    requestKind: "command",
    status: "pending",
    startedAt: at(6),
    updatedAt: at(9),
  } as const satisfies OrchestrationV2TurnItem;
  const paused = {
    ...capture,
    id: TurnItemId.make("fixture:pause"),
    toolName: "weasel_desktop.desktop_set_observation_mode",
    input: { mode: "disabled" },
    status: "completed",
    completedAt: at(10),
    updatedAt: at(10),
    outputOmitted: true,
  } as const satisfies OrchestrationV2TurnItem;
  const fullReceipt = {
    ...paused,
    outputOmitted: false,
    output: {
      schema: 1,
      status: "observation_mode_set",
      observation_mode: "disabled",
      observation_active: false,
      observation_generation: 2,
    },
  } as const;
  const view = (items: OrchestrationV2TurnItem[], confirmed = true) => (
    <ComputerUseStatus
      entries={items.map(entry)}
      environmentId={environmentId}
      runId={runId}
      confirmed={confirmed}
      isWorking
    />
  );
  await using screen = await render(view([capture]));
  const status = screen.getByRole("status", { name: "Computer Use activity" });
  expect(status.element().textContent).toContain("Fixture Editor");
  expect(status.element().textContent).toContain("Requesting screen capture");
  expect(screen.container.textContent).toContain("Phase 5s");
  expect(screen.container.textContent).toContain("Last event 2s ago");
  await screen.rerender(view([{ ...capture, input: { include_image: false } }]));
  expect(status.element().textContent).toContain("Requesting desktop observation");
  expect(status.element().textContent).not.toContain("screen capture");
  expect(screen.container.textContent).toContain("Phase 5s");
  await screen.rerender(view([capture, approval]));
  expect(status.element().textContent).toContain("Waiting for approval");
  expect(screen.container.textContent).toContain("Phase 4s");
  expect(screen.container.textContent).toContain("Last event 1s ago");

  mocks.useTurnItemDetail.mockImplementation((input) =>
    input ? { data: { item: fullReceipt } } : {},
  );
  await screen.rerender(view([paused]));
  expect(status.element().textContent).toContain("Observation disabled at this call");
  expect(screen.container.textContent).not.toContain("Phase");
  expect(mocks.useTurnItemDetail).toHaveBeenLastCalledWith(
    expect.objectContaining({
      environmentId,
      threadId,
      itemId: paused.id,
    }),
  );

  mocks.useTurnItemDetail.mockReturnValue({ data: { item: { ...fullReceipt, updatedAt: at(8) } } });
  await screen.rerender(view([paused]));
  expect(status.element().textContent).toContain("Observation policy unconfirmed");
  await screen.rerender(view([paused], false));
  expect(status.element().textContent).toContain("Activity unconfirmed");
  expect(status.element().textContent).not.toContain("Fixture Editor");
  expect(mocks.useTurnItemDetail).toHaveBeenLastCalledWith(null);
});
