import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Dimensions, View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { ChatGalleryContext } from "./chat-gallery-context";
import { UserMessage } from "./message";
import { createUserMessageExpansion } from "./user-message/expansion";
import { UserMessageExpansionContext } from "./user-message/expansion-context";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const noop = () => {};
const toast = { show: () => noop, copied: noop, error: noop };
const queryClient = new QueryClient();
const expansion = createUserMessageExpansion();
const files: AgentAttachment[] = Array.from({ length: 6 }, (_, i) => ({
  type: "uploaded_file",
  id: `file-${i}`,
  fileName: `data_cached_2026-12-10T07-30-0${i}.csv`,
  mimeType: "text/csv",
  size: 10,
  path: `/tmp/file-${i}.csv`,
}));

const issues: AgentAttachment[] = [
  {
    type: "github_issue",
    mimeType: "application/github-issue",
    number: 12966,
    title: "The composer pushes the text field and Send out of reach with many attachments",
    url: "https://example.test/12966",
  },
  {
    type: "github_issue",
    mimeType: "application/github-issue",
    number: 12514,
    title: "Attachment pills overlap when a name is long enough to fill the row",
    url: "https://example.test/12514",
  },
];

function SentMessageProviders({
  openGallery,
  children,
}: {
  openGallery: React.ContextType<typeof ChatGalleryContext>;
  children: React.ReactNode;
}) {
  return (
    <ViewportProvider>
      <QueryClientProvider client={queryClient}>
        <ToastApiProvider api={toast}>
          <CoreRegistriesProvider>
            <ChatGalleryContext.Provider value={openGallery}>
              {children}
            </ChatGalleryContext.Provider>
          </CoreRegistriesProvider>
        </ToastApiProvider>
      </QueryClientProvider>
    </ViewportProvider>
  );
}

function SentMessage({
  message,
  attachments,
  images,
  agentId,
  columnWidth,
  openGallery = null,
}: {
  message: string;
  attachments: AgentAttachment[];
  images?: React.ComponentProps<typeof UserMessage>["images"];
  agentId?: string;
  columnWidth: number;
  openGallery?: React.ContextType<typeof ChatGalleryContext>;
}) {
  const columnStyle = React.useMemo(() => ({ width: columnWidth }), [columnWidth]);
  return (
    <SentMessageProviders openGallery={openGallery}>
      <View testID="column" style={columnStyle}>
        <UserMessageExpansionContext.Provider value={expansion}>
          <UserMessage
            itemId="message-1"
            serverId="server-1"
            agentId={agentId}
            message={message}
            images={images}
            attachments={attachments}
            timestamp={0}
          />
        </UserMessageExpansionContext.Provider>
      </View>
    </SentMessageProviders>
  );
}

function bounds(testId: string): DOMRect {
  const found = container?.querySelector(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`Nothing rendered as ${testId}`);
  return found.getBoundingClientRect();
}

/** A chat column `columnWidth` wide on a screen `viewportWidth` wide: a phone, or a split. */
async function mountSent(
  attachments: AgentAttachment[],
  { viewportWidth, columnWidth }: { viewportWidth: number; columnWidth: number },
) {
  await page.viewport(viewportWidth, 852);
  await expect.poll(() => Dimensions.get("window").width).toBe(viewportWidth);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root?.render(
      <SentMessage message="Use these" attachments={attachments} columnWidth={columnWidth} />,
    ),
  );
}

const hasSummary = () => container?.querySelector('[data-testid="attachment-summary"]') !== null;
const hasChips = () => bounds("attachment-line").width > 0 && !hasSummary();

function expectInsideColumn(testId: string) {
  const column = bounds("column");
  const found = bounds(testId);
  expect(found.left).toBeGreaterThanOrEqual(column.left);
  expect(found.right).toBeLessThanOrEqual(column.right);
}

it("keeps a sent message's summary line inside the message column on a phone", async () => {
  await mountSent([...issues, ...files], { viewportWidth: 393, columnWidth: 361 });

  await expect.poll(hasSummary).toBe(true);
  expectInsideColumn("user-message");
  expectInsideColumn("attachment-summary");
});

it("shows a short pair as chips in a roomy chat and as a summary in a narrow one", async () => {
  const pair = files.slice(0, 2);
  await mountSent(pair, { viewportWidth: 1000, columnWidth: 700 });
  await expect.poll(hasChips).toBe(true);
  expect(bounds("attachment-line").height).toBe(28);
  expectInsideColumn("user-message");

  act(() => root?.render(<SentMessage message="Use these" attachments={pair} columnWidth={200} />));
  await expect.poll(hasSummary).toBe(true);
  expect(bounds("attachment-line").height).toBe(28);
  expectInsideColumn("user-message");
  expectInsideColumn("attachment-summary");
});

it("names a sent workspace file without an extension by its name, not its path", async () => {
  const path = "src/config/nested/deployment/Dockerfile";
  const dockerfile: AgentAttachment = {
    type: "text",
    mimeType: "text/plain",
    title: "Dockerfile",
    text: `Workspace file: ${path}`,
  };
  await mountSent([dockerfile], { viewportWidth: 1000, columnWidth: 700 });

  await expect.poll(() => container?.textContent ?? "").toContain("Dockerfile");
  expect(container?.textContent).not.toContain("src/config");
  expect(bounds("attachment-line").height).toBe(28);
});

it("opens a sent user image through the chat gallery context when available", async () => {
  const openGallery = vi.fn(() => true);
  const images = [
    {
      id: "sent-img-1",
      storageType: "web-indexeddb" as const,
      storageKey: "sent-img-1",
      mimeType: "image/png",
      fileName: "shot.png",
      createdAt: 1,
      byteSize: 64,
    },
  ];
  await page.viewport(1000, 852);
  await expect.poll(() => Dimensions.get("window").width).toBe(1000);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root?.render(
      <SentMessage
        message="Check screenshot"
        attachments={[]}
        images={images}
        agentId="agent-1"
        columnWidth={700}
        openGallery={openGallery}
      />,
    ),
  );

  await expect
    .poll(() => container?.querySelector('[aria-label="Open image attachment"]'))
    .not.toBeNull();
  const button = container.querySelector<HTMLElement>('[aria-label="Open image attachment"]');
  expect(container.textContent).not.toContain("shot.png");
  expect(container.textContent).not.toContain("PNG");
  const buttonRect = button?.getBoundingClientRect();
  expect(buttonRect?.width).toBeGreaterThanOrEqual(48);
  expect(buttonRect?.height).toBeGreaterThanOrEqual(48);
  expect(Math.abs((buttonRect?.width ?? 0) - (buttonRect?.height ?? 0))).toBeLessThanOrEqual(1);
  act(() => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(openGallery).toHaveBeenCalledWith(
    expect.objectContaining({
      source: { type: "attachment", metadata: images[0] },
    }),
    "message-1",
    "sent-img-1",
  );
});

it("keeps sent images as square thumbnails alongside compact non-image attachments", async () => {
  const images = [
    {
      id: "sent-img-mixed",
      storageType: "web-indexeddb" as const,
      storageKey: "sent-img-mixed",
      mimeType: "image/png",
      fileName: "preview.png",
      createdAt: 1,
      byteSize: 64,
    },
  ];
  await page.viewport(393, 852);
  await expect.poll(() => Dimensions.get("window").width).toBe(393);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root?.render(
      <SentMessage
        message="Mixed message"
        attachments={files}
        images={images}
        agentId="agent-1"
        columnWidth={361}
      />,
    ),
  );

  await expect.poll(hasSummary).toBe(true);
  expect(container.querySelector('[aria-label="Open image attachment"]')).not.toBeNull();
  expect(container.textContent).not.toContain("preview.png");
  expectInsideColumn("user-message");
  expectInsideColumn("attachment-summary");
});
