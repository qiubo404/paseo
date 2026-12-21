import { readFile } from "node:fs/promises";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { loadSessionMessageReaders } from "../support/helpers/new-workspace";
import type { SessionInboundMessage } from "@getpaseo/protocol/messages";
import { expect, test } from "../support/fixtures";
import { clickNewChat } from "../support/helpers/launcher";
import { expectComposerVisible } from "../support/helpers/composer";
import { expectAgentIdle } from "../support/helpers/agent-stream";
import {
  openAttachmentMenu,
  expectAttachmentSheetRowsOnTitleRail,
  openGithubPickerFromMenu,
  attachImageFromMenu,
  expectAttachmentPill,
  removeAttachmentPill,
  openImageLightbox,
  closeImageLightbox,
  pressInterruptShortcut,
  blurComposerInput,
  expectComposerDraft,
  expectComposerDisabled,
  expectComposerEditable,
  expectComposerFocused,
  expectComposerNotFocused,
  expectAttachButtonDisabled,
  fillComposerDraft,
  dropFileOnComposer,
  pasteFilesIntoComposer,
  pasteClipboardIntoComposer,
  sendDraftToQueue,
  expectQueuedMessageButton,
  startRunningMockAgent,
  selectGithubOption,
  expectGithubAttachmentPill,
  openGithubWorkspace,
} from "../support/helpers/composer";
import {
  delayBrowserAgentCreatedStatus,
  openNewWorkspaceComposer,
} from "../support/helpers/new-workspace";
import { gotoAppShell } from "../support/helpers/app";
import {
  waitForSidebarHydration,
  switchWorkspaceViaSidebar,
} from "../support/helpers/workspace-ui";
import { seedWorkspace } from "../support/helpers/seed-client";
import { hasGithubAuth, createTempGithubRepo } from "../support/helpers/github-fixtures";
import { getServerId } from "../support/helpers/server-id";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { attachFileFromMenu, controlFileUploadCompletion } from "../support/helpers/composer";

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const TEST_IMAGE = { name: "test.png", mimeType: "image/png", buffer: MINIMAL_PNG };
const TEST_JSON = {
  name: "config.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify({ composer: "drop" })),
};

test.describe("Composer attachments", () => {
  test("pasting copied document text keeps the text and attaches its image", async ({
    page,
    withWorkspace,
  }) => {
    const workspace = await withWorkspace({ prefix: "paste-document-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await expectComposerVisible(page);
    const text = "Copied paragraph with 한글.\nSecond line.";

    await pasteClipboardIntoComposer({
      page,
      text,
      html: "<p>Copied paragraph with 한글.</p><p>Second line.</p>",
      png: MINIMAL_PNG,
    });

    await expectComposerDraft(page, text);
    await expectAttachmentPill(page, "composer-image-attachment-pill");
  });

  test("pasting an image without text attaches it and leaves the draft empty", async ({
    page,
    withWorkspace,
  }) => {
    const workspace = await withWorkspace({ prefix: "paste-image-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await expectComposerVisible(page);

    await pasteClipboardIntoComposer({ page, png: MINIMAL_PNG });

    await expectAttachmentPill(page, "composer-image-attachment-pill");
    await expectComposerDraft(page, "");
  });

  test("selected file shows a loading attachment until upload is acknowledged", async ({
    page,
    withWorkspace,
  }) => {
    const upload = await controlFileUploadCompletion(page);
    const workspace = await withWorkspace({ prefix: "attach-upload-pending-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await expectComposerVisible(page);

    upload.hold();
    await attachFileFromMenu(page, TEST_JSON);
    await upload.waitForUpload();

    const pending = page.getByTestId("composer-pending-file-attachment");
    await expect(pending).toContainText(TEST_JSON.name);
    await expect(pending.getByRole("progressbar")).toBeVisible();
    await expect(page.getByTestId("composer-file-attachment-pill")).toHaveCount(0);

    upload.complete();
    await expect(pending).toHaveCount(0);
    await expect(page.getByTestId("composer-file-attachment-pill")).toContainText(TEST_JSON.name);
    await expectComposerEditable(page);
  });

  test("compact Plus menu aligns attachment rows with its sheet title", async ({
    page,
    withWorkspace,
  }) => {
    test.setTimeout(60_000);
    const workspace = await withWorkspace({ prefix: "attach-sheet-rails-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await expectComposerVisible(page);
    await page.setViewportSize({ width: 390, height: 844 });

    await openAttachmentMenu(page);

    await expectAttachmentSheetRowsOnTitleRail(page);
  });

  test("GitHub combobox does not render until the picker is opened", async ({
    page,
    withWorkspace,
  }) => {
    test.setTimeout(60_000);
    const workspace = await withWorkspace({ prefix: "attach-gh-lazy-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await expectComposerVisible(page);

    await expect(page.getByTestId("combobox-desktop-container")).not.toBeVisible();

    await openGithubPickerFromMenu(page);

    await expect(page.getByPlaceholder("Search issues and PRs...")).toBeVisible({ timeout: 5_000 });
    await expect(
      page.getByTestId("combobox-empty-text").or(page.getByText("Searching...")),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("attaches an issue and a pull request from the repository picker", async ({ page }) => {
    test.setTimeout(120_000);
    if (!hasGithubAuth()) {
      test.skip(true, "GitHub auth not available in this environment");
    }
    const ghRepo = await createTempGithubRepo({
      category: "attachments",
      issues: [{ title: "fix: attachment issue" }],
      prs: [{ title: "feat: attachment pull request", state: "open" }],
    });
    const handle = await openGithubWorkspace(page, ghRepo.prs[0].localPath);
    try {
      await clickNewChat(page);
      await expectComposerVisible(page);
      // Choose from the repository list. Newly created repositories are not
      // necessarily available in GitHub's separate text-search index yet.
      await selectGithubOption(page, "", `issue:${ghRepo.issues[0].number}`);
      await expectGithubAttachmentPill(page, ghRepo.issues[0]);
      await selectGithubOption(page, "", `change_request:${ghRepo.prs[0].number}`);
      await expectGithubAttachmentPill(page, ghRepo.prs[0]);
      await expectGithubAttachmentPill(page, ghRepo.issues[0]);
    } finally {
      await handle.cleanup();
      await ghRepo.cleanup();
    }
  });

  test.fixme("workspace-review pill suppresses on X-click and reappears after send", async () => {
    // The review attachment is created via InlineReviewEditor in surface.tsx (addComment action).
    // Automating this requires: a workspace with staged changes, navigating to the diff panel,
    // hovering the gutter "+" button, typing a comment, and submitting. A dedicated
    // helpers/review.ts with addInlineReviewComment(page, filePath, lineNumber, comment) is
    // needed before this can be exercised end-to-end.
  });

  test("attaches files from the menu, clipboard, and drag and drop", async ({
    page,
    withWorkspace,
  }) => {
    test.setTimeout(60_000);
    const workspace = await withWorkspace({ prefix: "attach-lightbox-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await expectComposerVisible(page);

    await test.step("open the available attachment choices", async () => {
      await openAttachmentMenu(page);
      await expect(page.getByTestId("message-input-attachment-menu-item-image")).toBeVisible();
      await expect(page.getByTestId("message-input-attachment-menu-item-github")).toBeVisible();
      await page.keyboard.press("Escape");
    });

    await attachImageFromMenu(page, TEST_IMAGE);
    await expectAttachmentPill(page, "composer-image-attachment-pill");

    await openImageLightbox(page);
    await closeImageLightbox(page);

    await test.step("remove the image and attach a dropped file", async () => {
      await removeAttachmentPill(page, "composer-image-attachment-pill", "Remove image attachment");
      await expect(page.getByTestId("composer-image-attachment-pill")).toHaveCount(0);
      await blurComposerInput(page);
      await expectComposerNotFocused(page);
      await dropFileOnComposer(page, TEST_JSON);
      await expectAttachmentPill(page, "composer-file-attachment-pill");
      await expectComposerFocused(page);
    });

    await test.step("paste a Markdown file into the composer", async () => {
      const file = {
        name: "notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("# Clipboard notes"),
      };
      const handled = await pasteFilesIntoComposer(page, [file]);
      await expect(page.getByText(file.name, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: file.name, exact: true })).toBeVisible();
      expect(handled).toBe(true);
      await expectComposerDraft(page, "");
    });

    await test.step("dropping an image focuses the composer", async () => {
      await blurComposerInput(page);
      await expectComposerNotFocused(page);
      await dropFileOnComposer(page, TEST_IMAGE);
      await expectAttachmentPill(page, "composer-image-attachment-pill");
      await expectComposerFocused(page);
    });

    await test.step("paste a file and an image together", async () => {
      await removeAttachmentPill(page, "composer-image-attachment-pill", "Remove image attachment");
      await expect(page.getByTestId("composer-image-attachment-pill")).toHaveCount(0);
      const file = { ...TEST_JSON, name: "clipboard.json" };
      await pasteFilesIntoComposer(page, [file, TEST_IMAGE]);
      await expect(page.getByRole("button", { name: file.name, exact: true })).toBeVisible();
      await expectAttachmentPill(page, "composer-image-attachment-pill");
    });
  });

  test("dropped JSON file renders as a file attachment in New Workspace", async ({ page }) => {
    test.setTimeout(120_000);
    const workspace = await seedWorkspace({ repoPrefix: "attach-drop-new-workspace-" });

    try {
      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      await switchWorkspaceViaSidebar({
        page,
        serverId: getServerId(),
        workspaceId: workspace.workspaceId,
      });

      await openNewWorkspaceComposer(page, {
        projectKey: workspace.projectKey,
        projectDisplayName: workspace.projectDisplayName,
      });

      await blurComposerInput(page);
      await expectComposerNotFocused(page);
      await dropFileOnComposer(page, TEST_JSON);

      await expectAttachmentPill(page, "composer-file-attachment-pill");
      await expectComposerFocused(page);
    } finally {
      await workspace.cleanup();
    }
  });

  test("submitting while agent is running queues the message and clears the draft", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "attach-queue-",
      model: "one-minute-stream",
      prompt: "Stay running for queue test.",
    });
    try {
      await fillComposerDraft(page, "queued draft text");
      await sendDraftToQueue(page);

      await expectQueuedMessageButton(page);
      await expectComposerDraft(page, "");
    } finally {
      await agent.cleanup();
    }
  });

  test("Escape interrupt cancels the running agent and preserves composer draft", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "attach-interrupt-",
      model: "ten-second-stream",
      prompt: "Stay running for interrupt test.",
    });
    try {
      await fillComposerDraft(page, "preserve me");
      await pressInterruptShortcut(page);

      await expectAgentIdle(page, 15_000);
      await expectComposerDraft(page, "preserve me");
    } finally {
      await agent.cleanup();
    }
  });

  test("Escape cancels file creation without interrupting the running agent", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "file-create-escape-",
      model: "one-minute-stream",
      prompt: "Stay running while a file draft is cancelled.",
    });
    try {
      await openFileExplorer(page);
      await page.getByTestId("files-new-file").click();
      const nameInput = page.getByTestId("file-explorer-name-input");
      await expect(nameInput).toBeVisible();

      await nameInput.press("Escape");

      await expect(nameInput).toBeHidden();
      await expect(page.getByRole("button", { name: /stop|cancel/i }).first()).toBeVisible();
    } finally {
      await agent.cleanup();
    }
  });

  test("composer is locked while new workspace agent is being created", async ({ page }) => {
    test.setTimeout(120_000);
    const serverId = getServerId();

    const agentCreatedDelay = await delayBrowserAgentCreatedStatus(page);
    const workspace = await seedWorkspace({ repoPrefix: "attach-lock-" });

    try {
      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      await switchWorkspaceViaSidebar({
        page,
        serverId,
        workspaceId: workspace.workspaceId,
      });

      await openNewWorkspaceComposer(page, {
        projectKey: workspace.projectKey,
        projectDisplayName: workspace.projectDisplayName,
      });
      await fillComposerDraft(page, "lock test prompt");
      const createButton = page
        .getByTestId("message-input-root")
        .getByRole("button", { name: "Create" });
      await expect(createButton).toBeVisible({ timeout: 30_000 });
      await createButton.click();

      await agentCreatedDelay.waitForCreateRequest();
      await agentCreatedDelay.waitForDelayedCreatedStatus();

      await expectComposerDisabled(page);
      await expectAttachButtonDisabled(page);

      agentCreatedDelay.release();

      await expectComposerEditable(page);
    } finally {
      agentCreatedDelay.release();
      await workspace.cleanup();
    }
  });
});

type SendRequest = Extract<SessionInboundMessage, { type: "send_agent_message_request" }>;

async function expectRetriedReviewUploads(sent: SendRequest[]) {
  for (const attempt of sent) {
    expect(attempt.attachments).toEqual([
      expect.objectContaining({
        type: "text",
        title: "截图 1 评审：test.png",
        text: expect.stringMatching(
          /^截图 1（test\.png）\n\n1\. 删除多余文字\nKeep spacing（位置：x [\d.]+%，y [\d.]+%）$/,
        ),
      }),
      expect.objectContaining({
        type: "uploaded_file",
        role: "image",
        fileName: TEST_IMAGE.name,
        mimeType: TEST_IMAGE.mimeType,
      }),
    ]);
    const upload = attempt.attachments?.[1];
    if (upload?.type !== "uploaded_file") throw new Error("Missing uploaded review image");
    expect(await readFile(upload.path)).toEqual(TEST_IMAGE.buffer);
  }
  expect(sent[1].attachments?.[0]).toEqual(sent[0].attachments?.[0]);
}

test("image review saves, restores, edits and sends comments with the original image", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "image-review-", git: false });
  try {
    const agent = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      model: "e2e-fast-stream",
      featureValues: { mockPromptRejections: 1 },
    });
    const frames = await loadSessionMessageReaders();
    const sent: SendRequest[] = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        const message = frames.client(payload);
        if (message?.type === "send_agent_message_request") sent.push(message);
      }),
    );
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
    await expectComposerVisible(page);
    await page.setViewportSize({ width: 1280, height: 1000 });
    await attachImageFromMenu(page, TEST_IMAGE);
    await openImageLightbox(page);
    const image = page.getByTestId("attachment-lightbox-image");
    const done = page.getByTestId("image-review-done");
    const toolbar = page.getByTestId("image-review-toolbar");
    await expect
      .poll(async () => {
        const picture = await image.boundingBox();
        const dock = await toolbar.boundingBox();
        return picture && dock ? dock.x - picture.x - picture.width : Infinity;
      })
      .toBeLessThanOrEqual(24);
    await expect(page.getByTestId("image-review-controls")).toHaveCount(0);
    await expect(page.getByTestId("image-review-comment")).toHaveCount(0);
    const imageBounds = await image.boundingBox();
    const toolbarBounds = await toolbar.boundingBox();
    const doneBounds = await done.boundingBox();
    if (!imageBounds || !toolbarBounds || !doneBounds)
      throw new Error("Missing image review controls geometry");
    expect(toolbarBounds.x).toBeGreaterThan(imageBounds.x + imageBounds.width);
    expect(toolbarBounds.x - imageBounds.x - imageBounds.width).toBeGreaterThanOrEqual(12);
    expect(
      Math.abs(
        toolbarBounds.y + toolbarBounds.height / 2 - (imageBounds.y + imageBounds.height / 2),
      ),
    ).toBeLessThan(2);
    expect(doneBounds.x).toBeGreaterThan(imageBounds.x + imageBounds.width);
    expect(imageBounds.x + imageBounds.width / 2).toBeCloseTo(1280 / 2, 0);
    expect(imageBounds.y + imageBounds.height / 2).toBeCloseTo(1000 / 2, 0);
    expect(imageBounds.height).toBeGreaterThan(900);
    expect(imageBounds.y).toBeGreaterThanOrEqual(32);
    expect(1000 - imageBounds.y - imageBounds.height).toBeGreaterThanOrEqual(32);
    await image.click({ position: { x: 160, y: 160 } });
    const editor = page.getByTestId("image-review-comment");
    const popup = await page.getByTestId("image-review-editor").boundingBox();
    if (!popup) throw new Error("Missing floating comment editor");
    expect(popup.y).toBeLessThan(imageBounds.y + imageBounds.height);
    await editor.fill("Remove this label");
    const save = page.getByTestId("image-review-save");
    await expect(save).toHaveText("↑");
    const arrowBounds = await save.boundingBox();
    const compactEditor = await page.getByTestId("image-review-editor").boundingBox();
    if (!arrowBounds || !compactEditor) throw new Error("Missing compact annotation controls");
    expect(arrowBounds.width).toBe(28);
    expect(arrowBounds.height).toBe(28);
    expect(compactEditor.height).toBeLessThan(80);
    await expect(page.getByTestId("image-review-delete")).toHaveCount(0);
    await save.click();
    await expect(page.getByTestId("image-review-pin-1")).toBeVisible();
    await page.getByTestId("image-review-done").click();
    await expect(page.getByRole("textbox", { name: "Message agent..." }).first()).toBeFocused();
    await expect(page.getByTestId("image-review-count")).toHaveText("1");
    await page.reload();
    await expectComposerVisible(page);
    await openImageLightbox(page);
    await page.getByTestId("image-review-pin-1").click();
    await expect(editor).toHaveValue("Remove this label");
    await editor.fill("删除多余文字");
    await editor.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true });
    await expect(editor).toBeVisible();
    await editor.press("Shift+Enter");
    await editor.pressSequentially("Keep spacing");
    await expect(editor).toHaveValue("删除多余文字\nKeep spacing");
    // Closing the preview commits a nonempty editor without a separate save click.
    await page.getByTestId("image-review-done").click();
    await openImageLightbox(page);
    await page.getByTestId("image-review-pin-1").click();
    await expect(editor).toHaveValue("删除多余文字\nKeep spacing");
    await editor.press("Enter");
    const currentImage = await image.boundingBox();
    if (!currentImage) throw new Error("Missing image after restoring comments");
    await image.click({ position: { x: currentImage.width - 40, y: currentImage.height - 40 } });
    await editor.fill("Temporary comment");
    const edgeEditor = await page.getByTestId("image-review-editor").boundingBox();
    const edgeCanvas = await page.getByTestId("attachment-lightbox-canvas").boundingBox();
    if (!edgeEditor || !edgeCanvas) throw new Error("Missing annotation near the image edge");
    expect(edgeEditor.x + edgeEditor.width).toBeLessThanOrEqual(edgeCanvas.x + edgeCanvas.width);
    expect(edgeEditor.y + edgeEditor.height).toBeLessThanOrEqual(edgeCanvas.y + edgeCanvas.height);
    await editor.press("Enter");
    await page.getByTestId("image-review-pin-2").click({ button: "right" });
    await page.getByTestId("image-review-delete").click();
    await expect(page.getByTestId("image-review-pin-2")).toHaveCount(0);
    const initialBounds = await image.boundingBox();
    const initialPin = await page.getByTestId("image-review-pin-1").boundingBox();
    if (!initialBounds || !initialPin) throw new Error("Missing image review geometry");
    const relativeX = (initialPin.x - initialBounds.x) / initialBounds.width;
    const relativeY = (initialPin.y + initialPin.height - initialBounds.y) / initialBounds.height;
    await image.hover();
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    const zoomedBounds = await image.boundingBox();
    const zoomedPin = await page.getByTestId("image-review-pin-1").boundingBox();
    if (!zoomedBounds || !zoomedPin) throw new Error("Missing zoomed image review geometry");
    expect(zoomedBounds.width).toBeGreaterThan(initialBounds.width);
    expect(zoomedPin.width).toBeCloseTo(initialPin.width, 3);
    expect((zoomedPin.x - zoomedBounds.x) / zoomedBounds.width).toBeCloseTo(relativeX, 3);
    expect((zoomedPin.y + zoomedPin.height - zoomedBounds.y) / zoomedBounds.height).toBeCloseTo(
      relativeY,
      3,
    );
    const zoomedDone = await done.boundingBox();
    const canvas = await page.getByTestId("attachment-lightbox-canvas").boundingBox();
    if (!zoomedDone || !canvas) throw new Error("Missing zoomed review controls");
    expect(zoomedDone.x).toBeGreaterThanOrEqual(canvas.x + canvas.width);
    await page.mouse.move(640, 300);
    await page.mouse.down();
    await page.mouse.move(660, 320, { steps: 5 });
    await page.mouse.up();
    await expect(editor).not.toBeVisible();
    await expect(page.getByTestId("image-review-pin-2")).toHaveCount(0);
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect
      .poll(async () => {
        const picture = await image.boundingBox();
        const dock = await toolbar.boundingBox();
        return picture && dock
          ? Math.abs(dock.y + dock.height / 2 - (picture.y + picture.height / 2))
          : Infinity;
      })
      .toBeLessThan(2);
    const resizedImage = await image.boundingBox();
    const resizedPin = await page.getByTestId("image-review-pin-1").boundingBox();
    if (!resizedImage || !resizedPin) throw new Error("Missing resized review geometry");
    expect(resizedImage.x + resizedImage.width / 2).toBeCloseTo(1000 / 2, 0);
    expect(resizedImage.y + resizedImage.height / 2).toBeCloseTo(800 / 2, 0);
    expect(resizedImage.y).toBeGreaterThanOrEqual(32);
    expect(800 - resizedImage.y - resizedImage.height).toBeGreaterThanOrEqual(32);
    expect((resizedPin.x - resizedImage.x) / resizedImage.width).toBeCloseTo(relativeX, 3);
    expect((resizedPin.y + resizedPin.height - resizedImage.y) / resizedImage.height).toBeCloseTo(
      relativeY,
      3,
    );
    await page.screenshot({ path: testInfo.outputPath("image-review.png") });
    await page.getByTestId("image-review-done").click();
    await fillComposerDraft(page, "Apply the image review");
    await page.getByRole("textbox", { name: "Message agent..." }).first().press("Enter");
    await expect.poll(() => sent.length).toBe(1);
    await expect(
      page.getByRole("alert").filter({ hasText: "Requested mock prompt rejection" }),
    ).toBeVisible();
    await expect(page.getByTestId("image-review-count")).toHaveText("1");
    await expectComposerDraft(page, "Apply the image review");
    await page.getByRole("textbox", { name: "Message agent..." }).first().press("Enter");
    await expect.poll(() => sent.length).toBe(2);
    await expectRetriedReviewUploads(sent);
    await expect(page.getByTestId("composer-image-attachment-pill")).toHaveCount(0);
    await workspace.client.waitForFinish(agent.id, 30_000);
    await expectComposerEditable(page);
    const landscape = await page.evaluate(() => {
      const fixtureCanvas = document.createElement("canvas");
      fixtureCanvas.width = 1600;
      fixtureCanvas.height = 400;
      const context = fixtureCanvas.getContext("2d");
      if (!context) throw new Error("Missing canvas context");
      context.fillStyle = "#2468ac";
      context.fillRect(0, 0, fixtureCanvas.width, fixtureCanvas.height);
      return fixtureCanvas.toDataURL("image/png").split(",")[1];
    });
    await attachImageFromMenu(page, {
      name: "landscape.png",
      mimeType: "image/png",
      buffer: Buffer.from(landscape, "base64"),
    });
    await openImageLightbox(page);
    await expect
      .poll(async () => {
        const picture = await image.boundingBox();
        const dock = await toolbar.boundingBox();
        return picture && dock
          ? Math.abs(dock.y + dock.height / 2 - (picture.y + picture.height / 2))
          : Infinity;
      })
      .toBeLessThan(2);
    const landscapeBounds = await image.boundingBox();
    const landscapeToolbar = await toolbar.boundingBox();
    if (!landscapeBounds || !landscapeToolbar)
      throw new Error("Missing landscape preview geometry");
    expect(landscapeToolbar.x - landscapeBounds.x - landscapeBounds.width).toBeGreaterThanOrEqual(
      12,
    );
    expect(landscapeToolbar.x - landscapeBounds.x - landscapeBounds.width).toBeLessThanOrEqual(24);
    expect(landscapeBounds.x + landscapeBounds.width / 2).toBeCloseTo(1000 / 2, 0);
    expect(landscapeBounds.y + landscapeBounds.height / 2).toBeCloseTo(800 / 2, 0);
    expect(landscapeBounds.y).toBeGreaterThan(200);
    await done.click();
  } finally {
    await workspace.cleanup();
  }
});
