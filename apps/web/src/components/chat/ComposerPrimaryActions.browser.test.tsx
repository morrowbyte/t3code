import "~/index.css";

import { useState, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentIdentificationMode: () => "none",
  useClientSettings: () => false,
}));
vi.mock("../SidebarStageBackdrop", () => ({
  StageBackdropButtonArt: () => null,
  useSidebarStageBackdropVariant: () => null,
}));

import {
  CollapsedComposerStopAction,
  ComposerPrimaryActions,
  useComposerStopPhase,
} from "./ComposerPrimaryActions";

function setup() {
  return {
    compact: true,
    canOperateThread: true,
    pendingAction: null,
    isRunning: true,
    canInterrupt: true,
    canResume: false,
    isSendBusy: false,
    sendDisabledReason: null,
    isEnvironmentUnavailable: false,
    isPreparingWorktree: false,
    hasSendableContent: false,
    onPreviousPendingQuestion: vi.fn(),
    onInterrupt: vi.fn(),
    onResume: vi.fn(),
    onSubmitMessage: vi.fn(),
  } satisfies ComponentProps<typeof ComposerPrimaryActions>;
}

it.each(["resume", "draft", "question"] as const)(
  "keeps repeat Stop clicks from reaching the action that replaces it (%s)",
  async (mode) => {
    const props = setup();
    const submit = vi.fn();
    const pendingAction =
      mode === "question"
        ? {
            questionIndex: 0,
            isLastQuestion: true,
            canAdvance: true,
            isResponding: false,
            isComplete: true,
          }
        : null;
    const view = (overrides: Partial<ComponentProps<typeof ComposerPrimaryActions>> = {}) => (
      <form
        style={{ display: "flex", justifyContent: "flex-end", width: "400px" }}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <ComposerPrimaryActions {...props} pendingAction={pendingAction} {...overrides} />
      </form>
    );
    await using screen = await render(view());
    using _timers = fakeTimers();
    const stop = screen
      .getByRole("button", { name: "Stop generation" })
      .element() as HTMLButtonElement;
    const { x, y, width, height } = stop.getBoundingClientRect();
    const target = () =>
      document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button");
    await act(() => stop.click());
    await act(() =>
      (
        screen.getByRole("button", { name: "Stopping", exact: true }).element() as HTMLButtonElement
      ).click(),
    );
    expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
    expect(props.onInterrupt).toHaveBeenCalledTimes(1);
    await screen.rerender(
      view({
        isRunning: false,
        canInterrupt: false,
        canResume: true,
        hasSendableContent: mode === "draft",
      }),
    );
    const action = { resume: "Resume thread", draft: "Submit message", question: "Submit" }[mode];
    expect(screen.getByRole("button", { name: "Stop generation" }).query()).toBeNull();
    expect(target()).toBe(screen.getByRole("button", { name: action, exact: true }).element());
    await act(() => {
      for (let i = 0; i < 20; i++) target()?.click();
    });
    await act(() => vi.advanceTimersByTime(499));
    await act(() => target()?.click());
    expect(props.onResume).not.toHaveBeenCalled();
    expect(props.onSubmitMessage).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    await act(() => target()?.click());
    expect(
      { resume: props.onResume, draft: props.onSubmitMessage, question: submit }[mode],
    ).toHaveBeenCalledTimes(1);
    await screen.rerender(view());
    expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
  },
);

it("allows retry after ten seconds and protects a late stop", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} />);
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await act(() => vi.advanceTimersByTime(9_999));
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await act(() => vi.advanceTimersByTime(1));
  const retry = screen.getByRole("button", { name: "Retry stop", exact: true });
  await expect.element(retry).toHaveTextContent("Retry stop");
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("The stop request has not been confirmed.");
  await userEvent.tab();
  await expect.element(retry).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await screen.rerender(
    <ComposerPrimaryActions {...props} isRunning={false} canInterrupt={false} canResume />,
  );
  await act(() =>
    (screen.getByRole("button", { name: "Resume thread" }).element() as HTMLButtonElement).click(),
  );
  expect(props.onInterrupt).toHaveBeenCalledTimes(2);
  expect(props.onResume).not.toHaveBeenCalled();
});

it("keeps Stop pending across a permission failure", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} />);
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(
    <ComposerPrimaryActions {...props} canOperateThread={false} canInterrupt={false} />,
  );
  await screen.rerender(<ComposerPrimaryActions {...props} />);
  await expect
    .element(screen.getByRole("button", { name: "Stopping", exact: true }))
    .toBeDisabled();
  expect(props.onInterrupt).toHaveBeenCalledTimes(1);
});

it("keeps a pending stop when the run id clears and resets it for a different run", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} runId="first" />);
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(<ComposerPrimaryActions {...props} runId={null} />);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(<ComposerPrimaryActions {...props} runId="second" />);
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
});

it("swaps the collapsed composer's send button for Stop while a turn can be stopped", async () => {
  const onInterrupt = vi.fn();
  const collapsed = (overrides: { canInterrupt?: boolean; hasSendableContent?: boolean } = {}) => (
    <CollapsedComposerStopAction
      canOperateThread
      canInterrupt={overrides.canInterrupt ?? true}
      runId="run"
      hasSendableContent={overrides.hasSendableContent ?? false}
      isEditingQueuedMessage={false}
      onInterrupt={onInterrupt}
    >
      <button type="button">Send message</button>
    </CollapsedComposerStopAction>
  );
  await using screen = await render(collapsed({ hasSendableContent: true }));
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeVisible();
  await screen.rerender(collapsed());
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  await expect
    .element(screen.getByRole("button", { name: "Stopping", exact: true }))
    .toBeDisabled();
  await screen.rerender(collapsed({ canInterrupt: false }));
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeVisible();
});

it("shows the retry in a narrow collapsed composer without moving its right edge", async () => {
  const onInterrupt = vi.fn();
  const view = (canInterrupt: boolean) => (
    <div style={{ display: "flex", width: "260px", gap: "8px", alignItems: "center" }}>
      <button
        type="button"
        aria-label="Expand composer"
        className="min-w-0 flex-1 truncate text-left"
      >
        Ask anything...
      </button>
      <CollapsedComposerStopAction
        canOperateThread
        canInterrupt={canInterrupt}
        runId="run"
        hasSendableContent={false}
        isEditingQueuedMessage={false}
        onInterrupt={onInterrupt}
      >
        <button type="button">Send message</button>
      </CollapsedComposerStopAction>
    </div>
  );
  await using screen = await render(view(true));
  using _timers = fakeTimers();
  const stop = screen
    .getByRole("button", { name: "Stop generation" })
    .element() as HTMLButtonElement;
  const rightEdge = stop.getBoundingClientRect().right;
  await act(() => stop.click());
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await act(() => vi.advanceTimersByTime(10_000));

  const retry = screen.getByRole("button", { name: "Retry stop" });
  await expect.element(retry).toBeVisible();
  expect(retry.element().getBoundingClientRect().right).toBe(rightEdge);
  expect(
    screen.getByRole("button", { name: "Expand composer" }).element().getBoundingClientRect().width,
  ).toBeGreaterThan(100);
  await screen.rerender(view(false));
  expect(retry.query()).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeVisible();
  expect(onInterrupt).toHaveBeenCalledTimes(1);
});

it("keeps a remote stop pending when the mobile composer changes views", async () => {
  const props = setup();
  const view = (canInterrupt = true, threadKey = "remote:child") => (
    <SwitchingStopViews {...props} canInterrupt={canInterrupt} threadKey={threadKey} />
  );
  function SwitchingStopViews({
    threadKey,
    ...input
  }: Omit<typeof props, "canInterrupt"> & { threadKey: string; canInterrupt: boolean }) {
    const [expanded, setExpanded] = useState(false);
    const stopState = useComposerStopPhase({
      threadKey,
      runId: "slow-remote",
      canOperateThread: input.canOperateThread,
      canInterrupt: input.canInterrupt,
    });
    return (
      <div style={{ display: "flex", width: "260px", gap: "8px", justifyContent: "space-between" }}>
        <button type="button" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Collapse" : "Expand"}
        </button>
        {expanded ? (
          <ComposerPrimaryActions
            {...input}
            stopState={stopState}
            isRunning={input.canInterrupt}
            canResume
          />
        ) : (
          <CollapsedComposerStopAction
            canOperateThread={input.canOperateThread}
            canInterrupt={input.canInterrupt}
            stopState={stopState}
            hasSendableContent={false}
            isEditingQueuedMessage={false}
            onInterrupt={input.onInterrupt}
          >
            <button type="button" onClick={input.onResume}>
              Resume thread
            </button>
          </CollapsedComposerStopAction>
        )}
      </div>
    );
  }
  await using screen = await render(view());
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await act(() => vi.advanceTimersByTime(8_000));
  await act(() =>
    (screen.getByRole("button", { name: "Expand" }).element() as HTMLButtonElement).click(),
  );
  expect(screen.getByRole("button", { name: "Stop generation" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Stopping" }).element()).toBeDisabled();
  expect(props.onInterrupt).toHaveBeenCalledTimes(1);

  await act(() => vi.advanceTimersByTime(2_000));
  await expect.element(screen.getByRole("button", { name: "Retry stop" })).toBeVisible();
  await act(() =>
    (screen.getByRole("button", { name: "Collapse" }).element() as HTMLButtonElement).click(),
  );
  await expect.element(screen.getByRole("button", { name: "Retry stop" })).toBeVisible();

  await screen.rerender(view(false));
  const resume = screen
    .getByRole("button", { name: "Resume thread" })
    .element() as HTMLButtonElement;
  await act(() => resume.click());
  expect(props.onResume).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(500));
  await act(() => resume.click());
  expect(props.onResume).toHaveBeenCalledTimes(1);

  await screen.rerender(view());
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  expect(screen.getByRole("button", { name: "Stopping" }).element()).toBeDisabled();
  await screen.rerender(view(true, "different:child"));
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
});
