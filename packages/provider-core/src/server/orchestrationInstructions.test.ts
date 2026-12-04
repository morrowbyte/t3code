import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it("limits compute placement to assigned thread work and preserves authorized independent work", () => {
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "placement of this thread's assigned execution",
    );
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Separate VM, desktop or independent-owner work explicitly authorized by the user",
    );
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Automatic placement is app context, not a personal user instruction",
    );
    assert.notInclude(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "do not use `boat_environment` for that execution",
    );
    assert.notInclude(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "allocate another child VM only for concrete isolation or resource contention",
    );
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "check capacity/budget");
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Never raise budgets, subscriptions or permissions automatically",
    );
  });

  it("names other threads with their returned title and canonical link", () => {
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "actual thread title");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "returned canonical `link` verbatim");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "internal aliases such as U or V");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "one bounded `t3_thread_read`");
    assert.notInclude(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "t3-thread://v1/<threadId>");
  });

  it("route device work through device_open and give Claude the line that loads the tools", () => {
    for (const intent of ["`device_list`", "`device_open`", "`agent-device`", "ssh", "`hostId`"]) {
      assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, intent);
    }
    assert.notInclude(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__t3-code__device_list,mcp__t3-code__device_open,mcp__t3-code__device_screenshot,mcp__t3-code__device_close`.";
    assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
    );
  });

  it("open the app before the returned command's snapshots, screenshots and input", () => {
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      "its snapshots, screenshots and input need `open <app>` first,",
    );
  });

  it("recovers device actions without taking over another thread's session", () => {
    // DEVICE_IN_USE may suggest the owner's session or closing it. Recovery is scoped to ours.
    assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "reopen your own session if needed");
    assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "refresh stale state");
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      "Never reuse or close another thread's session",
    );
    assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "continue any independent work");
    assert.notInclude(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "tell the user and stop");
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      "drive a device over ssh only when the user explicitly asks",
    );
  });

  it("keeps follow-through in both default orchestration and ACP without overriding plan mode", () => {
    const prompt = "Fix and verify the feature.";
    const state = { hasT3Mcp: true, hasDeviceTools: false } as const;
    const entries = [
      t3OrchestrationSystemPrompt(true, false),
      t3OrchestrationPrompt({
        prompt,
        ...state,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      }),
      t3AcpPromptWithInstructions({ prompt, state: { ...state, interactionMode: "default" } }),
    ];
    for (const entry of entries) {
      assert.include(entry, "Inspect any partial effects, refresh relevant state");
      assert.include(entry, "Honor explicit stops and enforced access or approval boundaries");
      assert.include(entry, "partial result as the requested finished outcome");
    }
    const plan = t3AcpPromptWithInstructions({
      prompt,
      state: { ...state, interactionMode: "plan" },
    });
    assert.include(plan, "do not edit files or otherwise execute the implementation");
    assert.include(plan, "For execution requests");
  });

  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(t3OrchestrationSystemPrompt(true, true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(t3OrchestrationSystemPrompt(true, false), "## T3 Code devices");
    assert.isUndefined(t3OrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## T3 Code devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = { interactionMode: "default", hasT3Mcp: true, hasDeviceTools: false } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
  });
});
