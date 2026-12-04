import { RuntimeRequestId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import type { PendingApproval } from "../../session-logic";
import { ComposerPendingApprovalPanel } from "./ComposerPendingApprovalPanel";

function panel(overrides: Partial<PendingApproval>) {
  return (
    <ComposerPendingApprovalPanel
      approval={{
        requestId: RuntimeRequestId.make("approval-panel"),
        requestKind: "command",
        createdAt: "2026-10-18T00:00:00.000Z",
        responseCapability: "live",
        detail: "",
        ...overrides,
      }}
      pendingCount={1}
    />
  );
}
async function showDetails(container: HTMLElement) {
  await userEvent.click(container.querySelector("summary")!);
}

describe("ComposerPendingApprovalPanel", () => {
  it("shows why the provider is asking without opening technical details", async () => {
    const reason = "The build finished. Publish the checked artifacts to the staging registry.";
    await using screen = await render(panel({ reason, detail: "bun run publish:staging" }));
    const { container } = screen;

    const why = [...container.querySelectorAll("p")].find(
      (element) => element.textContent === reason,
    );
    expect(why).toBeDefined();
    expect(why?.closest("details")).toBeNull();
    expect(container.querySelector("details")?.open).toBe(false);
    expect(container.textContent).toContain(
      "The provider is waiting for a response to this request.",
    );

    await screen.rerender(
      panel({
        responseCapability: "not_resumable",
        reason,
        detail: "bun run publish:staging",
      }),
    );
    expect(container.textContent).toContain(reason);
    expect(container.textContent).not.toContain("The provider is waiting for a response");
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Provider process is gone.",
    );
  });

  it("keeps the complete command readable in provider details", async () => {
    const detail = `bun run release -- ${"x".repeat(500)}\nsecond line`;
    await using screen = await render(panel({ detail }));
    const { container } = screen;
    await showDetails(container);
    expect(container.querySelector("pre")?.textContent).toBe(detail);
    expect(container.textContent).not.toContain("Command approval requested");
  });
  it("keeps the approval kind available when the provider sends empty details", async () => {
    await using screen = await render(panel({ requestKind: "file-read" }));
    const { container } = screen;
    expect(container.querySelector("section")?.getAttribute("aria-label")).toBe(
      "File read approval",
    );
    expect(container.textContent).toContain("Read files");
    await showDetails(container);
    expect(container.querySelector("pre")?.textContent).toBe("No details supplied");
  });
  it.each(["Safari", "A".repeat(200)])(
    "preserves the full app name %s and approval message",
    async (appName) => {
      const detail = "Allow ChatGPT to access the selected application?";
      await using screen = await render(panel({ requestKind: "mcp-elicitation", appName, detail }));
      const { container } = screen;
      expect(container.textContent).toContain(appName);
      await showDetails(container);
      expect(container.querySelector("pre")?.textContent).toBe(detail);
    },
  );
});
