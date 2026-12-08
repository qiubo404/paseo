import { expect, test as base, type Page } from "../support/fixtures";
import { awaitAssistantMessage } from "../support/helpers/agent-stream";
import {
  expectChatHistoryAttachment,
  expectInFlightForkAvailable,
  expectLiveAssistantText,
  forkInFlightTurnToNewTab,
  forkMostRecentAssistantTurnToNewTab,
  forkMostRecentAssistantTurnToNewWorkspace,
  observeForkAttachment,
} from "../support/helpers/assistant-fork";
import { expectComposerVisible, submitMessage } from "../support/helpers/composer";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentOptions,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";
import { seedSavedSettingsHosts } from "../support/helpers/settings";
import {
  expectPickerSelected,
  selectWorkspaceIsolation,
  submitNewWorkspaceEmpty,
} from "../support/helpers/new-workspace";
import { checkoutBranch } from "../support/helpers/workspace";

const test = base.extend<{
  seedForkWorkspace: (options: MockAgentOptions) => Promise<MockAgentWorkspace>;
}>({
  seedForkWorkspace: async ({ browserName: _browserName }, provide) => {
    const sessions: MockAgentWorkspace[] = [];
    await provide(async (options) => {
      const session = await seedMockAgentWorkspace(options);
      sessions.push(session);
      return session;
    });
    await Promise.allSettled(sessions.map((session) => session.cleanup()));
  },
});

async function expectForkBeside(page: Page, agentId: string) {
  const source = page.getByTestId("workspace-pane-main");
  const destination = page
    .locator('[data-testid^="workspace-pane-"]')
    .filter({ has: page.getByTestId(/^workspace-tab-draft_/) });
  await expect(destination).toBeVisible();
  const paneTestId = await destination.getAttribute("data-testid");
  expect(paneTestId).not.toBe("workspace-pane-main");
  if (!paneTestId) throw new Error("Expected the fork destination pane to have a test id");
  const side = page.getByTestId(paneTestId);
  await expect(source.getByTestId(`workspace-tab-agent_${agentId}`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(side.getByTestId(/^workspace-tab-draft_/).last()).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(side.getByRole("button", { name: "Open chat history attachment" })).toBeVisible();
  return { source, side };
}

test.describe("Assistant fork menu", () => {
  test.describe.configure({ timeout: 180_000 });

  test("forks a failed assistant turn that has no provider message id", async ({
    page,
    seedForkWorkspace,
  }) => {
    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-failed-turn-",
      title: "Assistant fork failed turn",
      model: "ten-second-stream",
    });

    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    await submitMessage(page, "Emit a synthetic turn failure.");
    await expect(page.getByText("[System Error] Requested mock provider failure")).toBeVisible({
      timeout: 30_000,
    });

    await forkMostRecentAssistantTurnToNewTab(page);
    await expectChatHistoryAttachment(page);
  });

  test("forks a streaming assistant turn without interrupting it", async ({
    page,
    seedForkWorkspace,
  }) => {
    const visibleBeforeFork = "where the auto-scroll logic actually lives";
    const visibleAfterFork = "the first useful step is to read the relevant files";
    const sourceAgentTitle = "Assistant fork in flight";
    const forkAttachment = observeForkAttachment(page);

    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-in-flight-",
      title: sourceAgentTitle,
      model: "thirty-minute-stream",
    });

    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    await submitMessage(page, "Walk me through the scroll anchor behavior.");

    await expectInFlightForkAvailable(page);
    await expectLiveAssistantText(page, visibleBeforeFork);

    await forkInFlightTurnToNewTab(page);
    await expectChatHistoryAttachment(page);
    expect(await forkAttachment.waitForText()).toContain(visibleBeforeFork);
    await expect(page.getByRole("button", { name: "Menu backdrop", exact: true })).toHaveCount(0);

    const { source } = await expectForkBeside(page, session.agentId);
    await expect(source.getByTestId("assistant-message").last()).toContainText(visibleAfterFork, {
      timeout: 60_000,
    });
  });

  test("opens fork drafts beside the source and reuses the right pane", async ({
    page,
    seedForkWorkspace,
  }) => {
    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-focused-tab-",
      title: "Assistant fork focused tab",
      initialPrompt: "emit 1 coalesced agent stream updates for initial assistant fork turn.",
      model: "ten-second-stream",
    });

    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    await awaitAssistantMessage(page);
    await session.client.waitForFinish(session.agentId, 45_000);

    await submitMessage(page, "emit 1 coalesced agent stream updates while this tab is visible.");
    await session.client.waitForFinish(session.agentId, 45_000);
    await awaitAssistantMessage(page);

    const agentTab = page.getByTestId(`workspace-tab-agent_${session.agentId}`);
    await expect(agentTab).toHaveAttribute("aria-selected", "true");

    await forkMostRecentAssistantTurnToNewTab(page);

    const { source, side } = await expectForkBeside(page, session.agentId);
    await expect(side.getByRole("textbox", { name: "Message agent..." })).toBeFocused();
    await expect(source.getByTestId(/^workspace-tab-draft_/)).toHaveCount(0);
    const paneCount = await page.locator('[data-testid^="workspace-pane-"]').count();

    await forkMostRecentAssistantTurnToNewTab(page);

    await expect(side.getByTestId(/^workspace-tab-draft_/)).toHaveCount(2);
    await expectForkBeside(page, session.agentId);
    await expect(page.locator('[data-testid^="workspace-pane-"]')).toHaveCount(paneCount);
  });

  test("keeps the fork attachment after submitting an existing-workspace draft tab", async ({
    page,
    seedForkWorkspace,
  }) => {
    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-tab-submit-",
      title: "Assistant fork tab submit",
      initialPrompt: "emit 1 coalesced agent stream updates for assistant fork tab submit.",
      model: "ten-second-stream",
    });

    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    await awaitAssistantMessage(page);
    await session.client.waitForFinish(session.agentId, 45_000);

    await forkMostRecentAssistantTurnToNewTab(page);
    await expectChatHistoryAttachment(page);

    const { side } = await expectForkBeside(page, session.agentId);
    await side.getByRole("textbox", { name: "Message agent..." }).press("Enter");

    const userMessage = side.getByTestId("user-message").filter({ hasText: "Chat history" }).last();
    await expect(userMessage).toBeVisible({ timeout: 30_000 });
    await expect(userMessage).not.toContainText("Source agent:");
  });

  test("keeps the source without an empty split when the fork connection fails", async ({
    page,
    seedForkWorkspace,
  }) => {
    const gate = await installDaemonWebSocketGate(page);
    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-disconnect-",
      title: "Assistant fork disconnect",
      initialPrompt: "emit 1 coalesced agent stream updates for fork disconnect.",
    });
    try {
      await openAgentRoute(page, session);
      await awaitAssistantMessage(page);
      await session.client.waitForFinish(session.agentId, 45_000);
      const panes = page.locator('[data-testid^="workspace-pane-"]');
      const paneCount = await panes.count();
      gate.holdNextClientRequest("agent.fork_context.request");

      await forkMostRecentAssistantTurnToNewTab(page);
      await gate.waitForHeldClientRequest();
      await gate.drop();

      await expect(page.getByTestId("app-toast-message")).toContainText(
        /connection|socket|dropped/i,
      );
      await expect(panes).toHaveCount(paneCount);
      await expect(page.getByTestId(/^workspace-tab-draft_/)).toHaveCount(0);
      await expect(page.getByTestId(`workspace-tab-agent_${session.agentId}`)).toHaveAttribute(
        "aria-selected",
        "true",
      );
    } finally {
      gate.restore();
    }
  });

  test("opens a compact fork in the current pane without creating a side pane", async ({
    page,
    seedForkWorkspace,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-compact-",
      title: "Assistant fork compact",
      initialPrompt: "emit 1 coalesced agent stream updates for compact fork.",
    });
    await openAgentRoute(page, session);
    await awaitAssistantMessage(page);
    await session.client.waitForFinish(session.agentId, 45_000);

    await forkMostRecentAssistantTurnToNewTab(page);
    await expectChatHistoryAttachment(page);
    await expectComposerVisible(page);

    await page.setViewportSize({ width: 1400, height: 900 });
    const main = page.getByTestId("workspace-pane-main");
    await expect(main.getByTestId(/^workspace-tab-draft_/)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(main.getByTestId(`workspace-tab-agent_${session.agentId}`)).toHaveAttribute(
      "aria-selected",
      "false",
    );
    await expect(
      page.locator('[data-testid^="workspace-pane-"]').filter({
        has: page.getByRole("textbox", { name: "Message agent..." }),
      }),
    ).toHaveCount(1);
  });

  test("forks an assistant turn into New Workspace and keeps the attachment across host changes", async ({
    page,
    seedForkWorkspace,
  }) => {
    await seedSavedSettingsHosts(page, [
      {
        serverId: getServerId(),
        label: "localhost",
        endpoint: `127.0.0.1:${getE2EDaemonPort()}`,
      },
      {
        serverId: "secondary-assistant-fork-host",
        label: "Secondary host",
        // The host does not need to be reachable; this pins that the draft-scoped
        // attachment survives changing the selected target host.
        endpoint: "127.0.0.1:9",
      },
    ]);

    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-workspace-",
      title: "Assistant fork workspace",
      initialPrompt: "emit 1 coalesced agent stream updates for assistant fork new workspace.",
      model: "ten-second-stream",
      repo: { withRemote: true, branches: ["main", "feature/fork-source"] },
    });
    checkoutBranch(session.cwd, "feature/fork-source");

    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    await awaitAssistantMessage(page);
    await session.client.waitForFinish(session.agentId, 45_000);

    await forkMostRecentAssistantTurnToNewWorkspace(page);

    await expect(page).toHaveURL(/\/new\?.*draftId=/, { timeout: 30_000 });
    await expectChatHistoryAttachment(page);

    // A fork continues the source agent's work, so it starts from the branch that agent is
    // on rather than the repository default a fresh workspace starts from.
    await selectWorkspaceIsolation(page, "worktree");
    await expectPickerSelected(page, "feature/fork-source");

    await page.getByTestId("host-picker-trigger").click();
    await page
      .getByTestId("new-workspace-host-picker-option-secondary-assistant-fork-host")
      .click();
    await expectChatHistoryAttachment(page);
  });

  test("keeps the fork attachment after the new agent receives its user message", async ({
    page,
    seedForkWorkspace,
  }) => {
    const session = await seedForkWorkspace({
      repoPrefix: "assistant-fork-submit-",
      title: "Assistant fork submit",
      initialPrompt: "emit 1 coalesced agent stream updates for assistant fork submit.",
      model: "ten-second-stream",
    });

    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    await awaitAssistantMessage(page);
    await session.client.waitForFinish(session.agentId, 45_000);

    await forkMostRecentAssistantTurnToNewWorkspace(page);
    await expectChatHistoryAttachment(page);

    await submitNewWorkspaceEmpty(page);

    const userMessage = page.getByTestId("user-message").filter({ hasText: "Chat history" }).last();
    await expect(userMessage).toBeVisible({ timeout: 30_000 });
    await expect(userMessage).not.toContainText("Source agent:");
  });
});
