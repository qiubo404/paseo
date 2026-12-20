import React, { act } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { createRoot, type Root } from "react-dom/client";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { ComposerCompactAttachments } from "./compact-tray";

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

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

const LABELS = {
  openImage: "Open image attachment",
  removeImage: "Remove image attachment",
  removeFile: "Remove file attachment",
  openGithub: (kind: string, numberLabel: string) => `Open ${kind} ${numberLabel}`,
  removeGithub: (kind: string, numberLabel: string) => `Remove ${kind} ${numberLabel}`,
};

const PENDING_ICON = <View />;
const noop = () => {};

function mount(node: React.ReactNode) {
  container = document.body.appendChild(document.createElement("div"));
  container.style.padding = "20px";
  root = createRoot(container);
  act(() =>
    root?.render(
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <ViewportProvider>
          <CoreRegistriesProvider>
            <KeyboardRoot>
              <PortalProvider>
                <BottomSheetModalProvider>
                  {node}
                  <PortalHost name="modal" />
                </BottomSheetModalProvider>
              </PortalProvider>
            </KeyboardRoot>
          </CoreRegistriesProvider>
        </ViewportProvider>
      </SafeAreaProvider>,
    ),
  );
}

function makeImage(id: string, fileName: string): AttachmentMetadata {
  return {
    id,
    storageType: "web-indexeddb",
    storageKey: id,
    mimeType: "image/png",
    fileName,
    createdAt: 1,
    byteSize: 64,
  };
}

function click(element: HTMLElement | null) {
  if (!element) throw new Error("Expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

it("renders draft images as square thumbnails without filename or type text", async () => {
  await page.viewport(1000, 852);
  const image = makeImage("draft-img-1", "image.png");
  const onOpenImage = vi.fn();
  const onRemove = vi.fn();
  const attachments: ComposerAttachment[] = [
    {
      kind: "image",
      metadata: image,
      comments: [{ id: "c1", x: 0.5, y: 0.5, text: "Adjust alignment" }],
    },
  ];

  mount(
    <ComposerCompactAttachments
      serverId="server-1"
      attachments={attachments}
      pendingFiles={[]}
      pendingIcon={PENDING_ICON}
      isComposerLocked={false}
      onOpen={noop}
      onOpenImage={onOpenImage}
      onRemove={onRemove}
      labels={LABELS}
    />,
  );

  const tray = document.querySelector<HTMLElement>('[data-testid="composer-attachment-tray"]');
  const pill = document.querySelector<HTMLElement>(
    '[data-testid="composer-image-attachment-pill"]',
  );
  const removeButton = document.querySelector<HTMLElement>(
    '[aria-label="Remove image attachment"]',
  );
  expect(tray).not.toBeNull();
  expect(pill).not.toBeNull();
  expect(removeButton).not.toBeNull();
  expect(tray?.textContent).not.toContain("image.png");
  expect(tray?.textContent).not.toContain("PNG");
  expect(document.querySelector('[data-testid="image-review-count"]')?.textContent).toBe("1");

  const rect = pill!.getBoundingClientRect();
  expect(rect.width).toBeGreaterThanOrEqual(48);
  expect(rect.height).toBeGreaterThanOrEqual(48);
  expect(Math.abs(rect.width - rect.height)).toBeLessThanOrEqual(1);

  expect(getComputedStyle(removeButton!).opacity).toBe("0");
  await userEvent.hover(pill!);
  await expect.poll(() => getComputedStyle(removeButton!).opacity).toBe("1");
  await expect.poll(() => getComputedStyle(removeButton!).pointerEvents).not.toBe("none");

  await userEvent.click(pill!);
  expect(onOpenImage).toHaveBeenCalledWith(image);

  await userEvent.click(removeButton!);
  expect(onRemove).toHaveBeenCalledWith(0);
});

it("preserves original attachment indices when removing mixed images and files", () => {
  const image = makeImage("draft-img-2", "screen.png");
  const onRemove = vi.fn();
  const attachments: ComposerAttachment[] = [
    {
      kind: "file",
      attachment: {
        type: "uploaded_file",
        id: "file-0",
        fileName: "notes.md",
        mimeType: "text/markdown",
        size: 12,
        path: "/tmp/notes.md",
      },
    },
    { kind: "image", metadata: image },
  ];

  mount(
    <ComposerCompactAttachments
      serverId="server-1"
      attachments={attachments}
      pendingFiles={[]}
      pendingIcon={PENDING_ICON}
      isComposerLocked={false}
      onOpen={noop}
      onRemove={onRemove}
      labels={LABELS}
    />,
  );

  expect(
    document.querySelector('[data-testid="composer-file-attachment-pill"]')?.textContent,
  ).toContain("notes.md");
  expect(
    document.querySelector('[data-testid="composer-attachment-tray"]')?.textContent,
  ).not.toContain("screen.png");

  click(document.querySelector<HTMLElement>('[aria-label="Remove image attachment"]'));
  expect(onRemove).toHaveBeenCalledWith(1);

  click(document.querySelector<HTMLElement>('[aria-label="Remove file attachment"]'));
  expect(onRemove).toHaveBeenCalledWith(0);
});
