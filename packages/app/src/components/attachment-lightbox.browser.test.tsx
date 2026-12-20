import { collectChatImages } from "@/agent-stream/chat-gallery";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { KeyboardRoot } from "@/keyboard";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { ChatImageLightbox } from "./chat-image-lightbox.web";
import React, { act, useCallback, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistAttachmentFromBlob } from "@/attachments/service";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { i18n } from "@/i18n/i18next";
import { WindowLayoutProvider } from "@/window-layout";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { RetainedChatContent as NativeChatContent } from "@/panels/retained-chat-content.native";
import { RetainedChatContent as WebChatContent } from "@/panels/retained-chat-content.web";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import type { ImageReviewBinding, ImageReviewComment } from "@/attachments/image-review";
import {
  AttachmentLightbox,
  type ImageLightboxSource,
  type ReviewNavigation,
} from "./attachment-lightbox";

interface FrameSample {
  image: { x: number; y: number; width: number; height: number } | null;
  error: boolean;
}

function nextFrame(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

function createPng(width: number, height: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable");
  context.fillStyle = "#3a7";
  context.fillRect(0, 0, width, height);
  return canvas.convertToBlob({ type: "image/png" });
}

function noop() {}

function isPainted(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (Number(getComputedStyle(node).opacity) === 0) return false;
  }
  return true;
}

/** What the next paint will show: the visible lightbox image box, and whether the error is up. */
function sampleFrame(): FrameSample {
  const image = document.querySelector('[data-testid="attachment-lightbox-image"]');
  const rect = image?.getBoundingClientRect();
  const visible = image && rect && rect.width > 0 && rect.height > 0 && isPainted(image);
  return {
    image: visible
      ? {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
      : null,
    error: (document.body.textContent ?? "").includes("Couldn't load image"),
  };
}

/** Samples every frame from the open until the image has held one box for 20 frames. */
async function recordOpening(open: () => void): Promise<FrameSample[]> {
  const samples: FrameSample[] = [];
  open();
  let stableFrames = 0;
  for (let frame = 0; frame < 300 && stableFrames < 20; frame += 1) {
    await nextFrame();
    const sample = sampleFrame();
    const previous = samples.at(-1);
    stableFrames =
      sample.image && JSON.stringify(sample.image) === JSON.stringify(previous?.image)
        ? stableFrames + 1
        : 0;
    samples.push(sample);
  }
  return samples;
}

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function renderLightbox(source: ImageLightboxSource | null) {
  root.render(
    <CoreRegistriesProvider>
      <SafeAreaProvider>
        <WindowLayoutProvider>
          <AttachmentLightbox source={source} onClose={noop} />
        </WindowLayoutProvider>
      </SafeAreaProvider>
    </CoreRegistriesProvider>,
  );
}

async function expectOpeningPaintsOnlyTheFittedImage(source: ImageLightboxSource) {
  const samples = await recordOpening(() => renderLightbox(source));
  const fitted = samples.at(-1)?.image;

  expect(fitted, "the image never settled").toBeTruthy();
  expect(samples.filter((sample) => sample.error)).toEqual([]);
  expect(
    samples.filter(
      (sample) => sample.image && JSON.stringify(sample.image) !== JSON.stringify(fitted),
    ),
  ).toEqual([]);
}

describe("AttachmentLightbox opening in the browser", () => {
  it("paints the fitted attachment image as its first image frame", async () => {
    const metadata = await persistAttachmentFromBlob({
      blob: await createPng(2400, 1600),
      mimeType: "image/png",
      fileName: "screenshot.png",
    });

    await expectOpeningPaintsOnlyTheFittedImage({ type: "attachment", metadata });
  });

  it("paints only the fitted image when the same attachment opens again", async () => {
    const metadata = await persistAttachmentFromBlob({
      blob: await createPng(2400, 1600),
      mimeType: "image/png",
      fileName: "screenshot.png",
    });
    const source: ImageLightboxSource = { type: "attachment", metadata };

    await expectOpeningPaintsOnlyTheFittedImage(source);
    await act(async () => renderLightbox(null));
    await expectOpeningPaintsOnlyTheFittedImage(source);
  });

  it("shows an image the browser reports no natural size for", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0"></svg>';
    const uri = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));

    await expectOpeningPaintsOnlyTheFittedImage({ type: "uri", uri });
  });

  it("paints the fitted timeline image as its first image frame", async () => {
    const uri = URL.createObjectURL(await createPng(2400, 1600));

    await expectOpeningPaintsOnlyTheFittedImage({ type: "uri", uri });
  });
});

let openImage: (() => void) | null = null;

function ThreadWithImage({ uri }: { uri: string }) {
  const [source, setSource] = useState<ImageLightboxSource | null>(null);
  openImage = () => setSource({ type: "uri", uri });
  const close = useCallback(() => setSource(null), []);
  return <AttachmentLightbox source={source} onClose={close} />;
}

function isLightboxShown(): boolean {
  return document.querySelector('[data-testid="attachment-lightbox-backdrop"]') !== null;
}

describe("AttachmentLightbox when its chat leaves the screen", () => {
  for (const [platform, ChatContent] of [
    ["web", WebChatContent],
    ["native", NativeChatContent],
  ] as const) {
    it(`closes on ${platform} when another session takes over, and stays closed on return`, async () => {
      const uri = URL.createObjectURL(await createPng(400, 300));
      const showThread = (active: boolean) =>
        root.render(
          <CoreRegistriesProvider>
            <SafeAreaProvider>
              <WindowLayoutProvider>
                <RetainedPanelActivity active={active}>
                  <ChatContent>
                    <ThreadWithImage uri={uri} />
                  </ChatContent>
                </RetainedPanelActivity>
              </WindowLayoutProvider>
            </SafeAreaProvider>
          </CoreRegistriesProvider>,
        );
      await act(async () => showThread(true));
      await act(async () => openImage?.());
      expect(isLightboxShown()).toBe(true);

      await act(async () => showThread(false));
      expect(isLightboxShown()).toBe(false);

      await act(async () => showThread(true));
      expect(isLightboxShown()).toBe(false);
    });
  }
});

it("keeps all three toolbar rows equal and reviews chat images independently", async () => {
  await page.viewport(1200, 850);
  const draftKey = buildDraftStoreKey({ serverId: "test", agentId: crypto.randomUUID() });
  const entries = await Promise.all(
    [320, 480].map(async (width) => {
      const uri = URL.createObjectURL(await createPng(width, 600));
      return {
        occurrence: String(width),
        sourceId: uri,
        load: async () => ({ type: "uri" as const, uri }),
      };
    }),
  );
  const close = vi.fn();
  const target = Object.freeze({
    draftKey,
    source: await entries[0]!.load(),
    gallery: { entries, start: 0 },
  });
  const client = new QueryClient();
  const get = (id: string) => page.getByTestId("image-review-" + id);
  const rect = (id: string) => get(id).element().getBoundingClientRect();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <CoreRegistriesProvider>
            <KeyboardRoot>
              <SafeAreaProvider>
                <WindowLayoutProvider>
                  <ChatImageLightbox target={target} onClose={close} />
                </WindowLayoutProvider>
              </SafeAreaProvider>
            </KeyboardRoot>
          </CoreRegistriesProvider>
        </QueryClientProvider>,
      ),
    );
    await expect.element(get("done")).toBeEnabled();
    await expect.element(get("previous")).toBeDisabled();
    await vi.waitFor(() => {
      const image = sampleFrame().image!;
      const dock = rect("toolbar");
      expect(dock.x - image.x - image.width).toBeGreaterThan(0);
      expect(dock.x - image.x - image.width).toBeLessThan(30);
      expect(Math.abs(dock.y + dock.height / 2 - image.y - image.height / 2)).toBeLessThan(2);
    });
    const save = rect("done");
    await expect.element(get("done")).toHaveTextContent("Save");
    await expect.element(get("close")).toHaveTextContent("Close");
    for (const id of ["close", "navigation"]) {
      expect(rect(id).height).toBe(save.height);
      expect(rect(id).width).toBe(save.width);
      expect(rect(id).x).toBe(save.x);
    }
    expect(rect("previous").width).toBe(rect("next").width);
    expect(rect("next").height).toBe(save.height);
    const gap = rect("close").y - save.bottom;
    expect(gap).toBeGreaterThan(0);
    expect(rect("navigation").y - rect("close").bottom).toBe(gap);
    await page.getByTestId("attachment-lightbox-image").click({ position: { x: 20, y: 20 } });
    await get("comment").fill("first note");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(get("comment")).toHaveValue("first note");
    await get("next").click();
    await expect.element(get("next")).toBeDisabled();
    await expect.element(get("done")).toBeEnabled();
    await expect.element(get("pin-1")).not.toBeInTheDocument();
    await get("close").click();
    expect(close).not.toHaveBeenCalled();
    await expect.element(get("toolbar")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(get("toolbar")).toBeVisible();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(get("pin-1")).toBeVisible();
    await get("done").click();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    const attachments = useDraftStore.getState().getDraftInput(draftKey)?.attachments;
    expect(attachments).toHaveLength(1);
    expect(attachments?.[0]).toMatchObject({ kind: "image", comments: [{ text: "first note" }] });
  } finally {
    entries.forEach((entry) => URL.revokeObjectURL(entry.sourceId));
    client.clear();
  }
});

it("collects uploads and Markdown images in conversation order, excluding code samples", () => {
  const timestamp = new Date();
  const entries = collectChatImages({
    agentId: "agent",
    serverId: "server",
    workspaceRoot: "/project",
    client: null,
    items: [
      {
        kind: "assistant_message",
        id: "a",
        timestamp,
        text: "![a](https://example.com/a.png)\n\n`![hidden](hidden.png)`",
      },
      {
        kind: "user_message",
        id: "b",
        timestamp,
        text: "",
        images: [
          {
            id: "upload",
            storageType: "web-indexeddb",
            storageKey: "upload",
            mimeType: "image/png",
            createdAt: 1,
          },
        ],
      },
      {
        kind: "assistant_message",
        id: "c",
        timestamp,
        text: "![b](https://example.com/b.png)\n\n![a](https://example.com/a.png)",
      },
    ],
  });
  expect(entries.map((entry) => entry.sourceId)).toEqual([
    "https://example.com/a.png",
    "upload",
    "https://example.com/b.png",
    "https://example.com/a.png",
  ]);
  expect(entries[0]?.occurrence).not.toBe(entries[3]?.occurrence);
});

function ComposerReviewHarness({ uri, onClose }: { uri: string; onClose(): void }) {
  const [comments, setComments] = useState<ImageReviewComment[]>([]);
  const source = useMemo<ImageLightboxSource>(() => ({ type: "uri", uri }), [uri]);
  const review = useMemo<ImageReviewBinding>(
    () => ({ comments, onChange: setComments }),
    [comments],
  );
  return <AttachmentLightbox source={source} onClose={onClose} review={review} />;
}

it("commits a comment on first Enter and finishes composer image review on second Enter", async () => {
  await page.viewport(1200, 850);
  const uri = URL.createObjectURL(await createPng(600, 400));
  const close = vi.fn();
  const get = (id: string) => page.getByTestId("image-review-" + id);
  try {
    await act(async () =>
      root.render(
        <CoreRegistriesProvider>
          <KeyboardRoot>
            <SafeAreaProvider>
              <WindowLayoutProvider>
                <ComposerReviewHarness uri={uri} onClose={close} />
              </WindowLayoutProvider>
            </SafeAreaProvider>
          </KeyboardRoot>
        </CoreRegistriesProvider>,
      ),
    );
    await expect.element(get("toolbar")).toBeVisible();
    await expect.element(get("done")).toHaveTextContent("Done");
    await expect.element(get("close")).toHaveTextContent("Close");
    await vi.waitFor(() => {
      const image = sampleFrame().image!;
      const dock = get("toolbar").element().getBoundingClientRect();
      expect(dock.x - image.x - image.width).toBeGreaterThan(0);
      expect(dock.x - image.x - image.width).toBeLessThan(30);
      expect(Math.abs(dock.y + dock.height / 2 - image.y - image.height / 2)).toBeLessThan(2);
    });
    const doneRect = get("done").element().getBoundingClientRect();
    const closeRect = get("close").element().getBoundingClientRect();
    expect(closeRect.width).toBe(doneRect.width);
    expect(closeRect.height).toBe(doneRect.height);
    expect(closeRect.x).toBe(doneRect.x);
    await page.getByTestId("attachment-lightbox-image").click({ position: { x: 40, y: 40 } });
    await get("comment").fill("tighten spacing");
    await userEvent.keyboard("{Enter}");
    await expect.element(get("comment")).not.toBeInTheDocument();
    await expect.element(get("pin-1")).toBeVisible();
    expect(close).not.toHaveBeenCalled();

    await userEvent.keyboard("{Tab}");
    await userEvent.keyboard("{Enter}");
    await expect.element(get("comment")).toHaveValue("tighten spacing");
    expect(close).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    await expect.element(get("comment")).not.toBeInTheDocument();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  } finally {
    URL.revokeObjectURL(uri);
  }
});

it("saves chat image review on Enter after committing a comment, without hijacking Close", async () => {
  await page.viewport(1200, 850);
  const draftKey = buildDraftStoreKey({ serverId: "test", agentId: crypto.randomUUID() });
  const uri = URL.createObjectURL(await createPng(480, 360));
  const close = vi.fn();
  const target = Object.freeze({
    draftKey,
    source: { type: "uri" as const, uri },
  });
  const client = new QueryClient();
  const get = (id: string) => page.getByTestId("image-review-" + id);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <CoreRegistriesProvider>
            <KeyboardRoot>
              <SafeAreaProvider>
                <WindowLayoutProvider>
                  <ChatImageLightbox target={target} onClose={close} />
                </WindowLayoutProvider>
              </SafeAreaProvider>
            </KeyboardRoot>
          </CoreRegistriesProvider>
        </QueryClientProvider>,
      ),
    );
    await expect.element(get("done")).toBeEnabled();
    await page.getByTestId("attachment-lightbox-image").click({ position: { x: 30, y: 30 } });
    await get("comment").fill("update badge");
    await userEvent.keyboard("{Enter}");
    await expect.element(get("pin-1")).toBeVisible();
    expect(close).not.toHaveBeenCalled();

    (get("close").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(get("toolbar")).not.toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    await expect.element(get("toolbar")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    const attachments = useDraftStore.getState().getDraftInput(draftKey)?.attachments;
    expect(attachments).toHaveLength(1);
    expect(attachments?.[0]).toMatchObject({ kind: "image", comments: [{ text: "update badge" }] });
  } finally {
    URL.revokeObjectURL(uri);
    client.clear();
  }
});

function MultiImageComposerReviewHarness({
  uris,
  onClose,
}: {
  uris: readonly string[];
  onClose(): void;
}) {
  const [index, setIndex] = useState(0);
  const [layout] = useState<ReviewNavigation["layout"]>(() => ({}));
  const [commentsByIndex, setCommentsByIndex] = useState<Record<number, ImageReviewComment[]>>({});
  const source = useMemo<ImageLightboxSource>(
    () => ({ type: "uri", uri: uris[index]! }),
    [index, uris],
  );
  const onChange = useCallback(
    (updated: ImageReviewComment[]) => {
      setCommentsByIndex((previous) => ({ ...previous, [index]: updated }));
    },
    [index],
  );
  const review = useMemo<ImageReviewBinding>(
    () => ({ comments: commentsByIndex[index] ?? [], onChange }),
    [commentsByIndex, index, onChange],
  );
  const navigation = useMemo<ReviewNavigation>(
    () => ({
      index,
      count: uris.length,
      otherEdits: false,
      layout,
      move: setIndex,
    }),
    [index, layout, uris.length],
  );
  return (
    <AttachmentLightbox source={source} onClose={onClose} review={review} navigation={navigation} />
  );
}

it("switches between multiple composer draft images using the right-side square toolbar", async () => {
  await page.viewport(1200, 850);
  const uris = await Promise.all([
    createPng(320, 600).then((blob) => URL.createObjectURL(blob)),
    createPng(560, 420).then((blob) => URL.createObjectURL(blob)),
  ]);
  const close = vi.fn();
  const get = (id: string) => page.getByTestId("image-review-" + id);
  const rect = (id: string) => get(id).element().getBoundingClientRect();
  try {
    await act(async () =>
      root.render(
        <CoreRegistriesProvider>
          <KeyboardRoot>
            <SafeAreaProvider>
              <WindowLayoutProvider>
                <MultiImageComposerReviewHarness uris={uris} onClose={close} />
              </WindowLayoutProvider>
            </SafeAreaProvider>
          </KeyboardRoot>
        </CoreRegistriesProvider>,
      ),
    );
    await expect.element(get("done")).toHaveTextContent("Done");
    await expect.element(get("close")).toHaveTextContent("Close");
    await expect.element(get("previous")).toBeDisabled();
    await expect.element(get("next")).toBeEnabled();
    await vi.waitFor(() => {
      const image = sampleFrame().image!;
      const dock = rect("toolbar");
      expect(dock.x - image.x - image.width).toBeGreaterThan(0);
      expect(dock.x - image.x - image.width).toBeLessThan(30);
      expect(Math.abs(dock.y + dock.height / 2 - image.y - image.height / 2)).toBeLessThan(2);
    });
    const done = rect("done");
    for (const id of ["close", "navigation"]) {
      expect(rect(id).height).toBe(done.height);
      expect(rect(id).width).toBe(done.width);
      expect(rect(id).x).toBe(done.x);
    }

    await page.getByTestId("attachment-lightbox-image").click({ position: { x: 25, y: 25 } });
    await get("comment").fill("draft image 1 note");
    await get("next").click();
    await expect.element(get("next")).toBeDisabled();
    await expect.element(get("previous")).toBeEnabled();
    await expect.element(get("pin-1")).not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(get("pin-1")).toBeVisible();

    await get("close").click();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    uris.forEach((uri) => URL.revokeObjectURL(uri));
  }
});
