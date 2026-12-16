import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "./retained-panel";
import type { ImageReviewBinding, ImageReviewComment } from "@/attachments/image-review";
import type { AttachmentMetadata } from "@/attachments/types";
import type { AttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { AttachmentLightbox, type ImageLightboxSource } from "./attachment-lightbox";

vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));

const { theme, imageMetadata, useAttachmentPreviewUrlMock } = vi.hoisted(() => {
  const hoistedTheme = {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16 },
    iconSize: { sm: 14, md: 18, lg: 22 },
    borderWidth: { 1: 1 },
    opacity: { 50: 0.5 },
    borderRadius: { full: 999, md: 6, lg: 8 },
    fontSize: { xs: 11, sm: 13, base: 15 },
    fontWeight: { normal: "400" },
    colors: {
      surface1: "#111",
      surface2: "#222",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      border: "#555",
      borderAccent: "#444",
    },
  };

  const hoistedImageMetadata: AttachmentMetadata = {
    id: "img-1",
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: "img-1",
    fileName: "img-1.png",
    byteSize: 42,
    createdAt: 1,
  };

  return {
    theme: hoistedTheme,
    imageMetadata: hoistedImageMetadata,
    useAttachmentPreviewUrlMock: vi.fn<
      (metadata: AttachmentMetadata | null) => AttachmentPreviewUrl
    >(() => ({ status: "ready", url: "blob:preview" })),
  };
});
const attachmentSource: ImageLightboxSource = { type: "attachment", metadata: imageMetadata };
const assistantImageSource: ImageLightboxSource = {
  type: "uri",
  uri: "blob:assistant-image",
};

vi.mock("@/components/ui/context-menu", () => {
  const Container = ({ children }: React.PropsWithChildren) =>
    React.createElement("div", null, children);
  return {
    ContextMenu: Container,
    ContextMenuTrigger: ({
      children,
      onPress,
      testID,
    }: React.PropsWithChildren<{ onPress(event: React.MouseEvent): void; testID: string }>) => (
      <button type="button" data-testid={testID} onClick={onPress}>
        {children}
      </button>
    ),
    ContextMenuContent: Container,
    ContextMenuItem: ({
      children,
      onSelect,
      testID,
    }: React.PropsWithChildren<{ onSelect(): void; testID: string }>) => (
      <button type="button" data-testid={testID} onClick={onSelect}>
        {children}
      </button>
    ),
  };
});

vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: React.forwardRef(
    (
      {
        initialValue,
        onChangeText,
        testID,
        editable,
      }: {
        initialValue: string;
        onChangeText(text: string): void;
        testID: string;
        editable: boolean;
      },
      ref,
    ) => {
      const element = React.useRef<HTMLTextAreaElement>(null);
      React.useImperativeHandle(ref, () => ({
        getText: () => element.current?.value ?? "",
        getNativeRef: () => element.current,
      }));
      const change = React.useCallback(
        (event: React.FormEvent<HTMLTextAreaElement>) => onChangeText(event.currentTarget.value),
        [onChangeText],
      );
      return (
        <textarea
          ref={element}
          defaultValue={initialValue}
          data-testid={testID}
          disabled={!editable}
          onInput={change}
        />
      );
    },
  ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
    disabled,
  }: {
    children: React.ReactNode;
    onPress(): void;
    testID?: string;
    disabled?: boolean;
  }) =>
    React.createElement(
      "button",
      { type: "button", onClick: onPress, "data-testid": testID, disabled },
      children,
    ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
  useUnistyles: () => ({ theme, rt: { breakpoint: "md" } }),
}));

vi.mock("@/constants/platform", () => ({
  isWeb: true,
  isNative: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "composer.imageReview.saveToChat": "Save to chat",
        "composer.imageReview.done": "Done",
        "composer.imageReview.unsaved": "Unsaved review",
        "composer.imageReview.discard": "Discard",
        "composer.imageReview.continueEditing": "Keep editing",
        "common.actions.close": "Close",
        "message.attachments.closeImage": "Close image",
        "message.attachments.dismissImage": "Dismiss image",
        "message.attachments.imageLoadFailed": "Couldn't load image",
      })[key] ?? key,
  }),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("@/window-layout", () => ({
  WindowSafeArea: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "gesture-handler-root" }, children),
}));

vi.mock("@/components/zoomable-viewport/image", () => ({
  ZoomableImage: (props: Record<string, unknown>) => {
    const actions = props.actions as Array<{
      label: string;
      onPress: () => void;
      testID?: string;
    }>;
    const press = React.useCallback(
      () => (props.onContentPress as (point: { x: number; y: number }) => void)({ x: 0.3, y: 0.4 }),
      [props],
    );
    return React.createElement(
      "div",
      {
        "data-testid": `${String(props.testID)}-image`,
        "data-source": props.uri,
        role: "img",
      },
      actions.map((action) =>
        React.createElement(
          "button",
          {
            "aria-label": action.label,
            "data-testid": action.testID,
            key: action.label,
            onClick: action.onPress,
            type: "button",
          },
          action.label,
        ),
      ),
      props.onContentPress ? (
        <button type="button" data-testid="add-review-note" onClick={press}>
          Add note
        </button>
      ) : null,
      props.renderOverlay
        ? (props.renderOverlay as (layout: unknown) => React.ReactNode)({
            viewport: { width: 800, height: 600 },
            content: { x: 0, y: 0, width: 600, height: 500 },
          })
        : null,
    );
  },
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("react-native");
  const Modal = ({ visible = true, children }: { visible?: boolean; children?: React.ReactNode }) =>
    visible ? React.createElement("div", { "data-testid": "lightbox-modal" }, children) : null;
  return { ...actual, Modal };
});

vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: (metadata: AttachmentMetadata | null) =>
    useAttachmentPreviewUrlMock(metadata),
}));

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  dom.window.requestAnimationFrame = vi.fn(() => 1);
  dom.window.cancelAnimationFrame = vi.fn();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
  vi.stubGlobal("Element", dom.window.Element);
  vi.stubGlobal("HTMLTextAreaElement", dom.window.HTMLTextAreaElement);
  vi.stubGlobal("Node", dom.window.Node);
  vi.stubGlobal("navigator", dom.window.navigator);

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAttachmentPreviewUrlMock.mockReturnValue({ status: "ready", url: "blob:preview" });
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
  }
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

function render(element: React.ReactElement) {
  act(() => {
    root?.render(<CoreRegistriesProvider>{element}</CoreRegistriesProvider>);
  });
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

function queryByTestId(testID: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testID}"]`);
}

describe("AttachmentLightbox", () => {
  it("renders nothing when the source is null", () => {
    render(<AttachmentLightbox source={null} onClose={vi.fn()} />);

    expect(queryByTestId("attachment-lightbox-backdrop")).toBeNull();
    expect(queryByTestId("attachment-lightbox-image")).toBeNull();
  });

  it("renders the image when metadata is provided", () => {
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);

    const image = queryByTestId("attachment-lightbox-image");
    expect(image).not.toBeNull();
    expect(image?.getAttribute("data-source")).toBe("blob:preview");
  });

  it("renders a direct timeline image without resolving attachment storage", () => {
    render(<AttachmentLightbox source={assistantImageSource} onClose={vi.fn()} />);

    const image = queryByTestId("attachment-lightbox-image");
    expect(image?.getAttribute("data-source")).toBe("blob:assistant-image");
    expect(useAttachmentPreviewUrlMock).toHaveBeenLastCalledWith(null);
  });

  it("calls onClose when the backdrop is pressed", () => {
    const onClose = vi.fn();
    render(<AttachmentLightbox source={attachmentSource} onClose={onClose} />);

    const backdrop = queryByTestId("attachment-lightbox-backdrop");
    expect(backdrop).not.toBeNull();
    click(backdrop!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when the close button is pressed", () => {
    const onClose = vi.fn();
    render(<AttachmentLightbox source={attachmentSource} onClose={onClose} />);

    const closeButton = document.querySelector(
      '[aria-label="Close image"][data-testid="attachment-lightbox-close"]',
    );
    expect(closeButton).not.toBeNull();
    click(closeButton!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows error text when the preview URL fails to resolve", () => {
    useAttachmentPreviewUrlMock.mockReturnValue({ status: "failed" });
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);

    expect(queryByTestId("attachment-lightbox-image")).toBeNull();
    expect(document.body.textContent ?? "").toContain("Couldn't load image");
  });

  it("shows neither the image nor an error while the preview URL resolves", () => {
    useAttachmentPreviewUrlMock.mockReturnValue({ status: "loading" });
    render(<AttachmentLightbox source={attachmentSource} onClose={vi.fn()} />);

    expect(queryByTestId("attachment-lightbox-image")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("Couldn't load image");
  });

  it("closes on Escape key on web", () => {
    const onClose = vi.fn();
    render(<AttachmentLightbox source={attachmentSource} onClose={onClose} />);

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores Enter when the lightbox is not in review mode", () => {
    const onClose = vi.fn();
    render(<AttachmentLightbox source={attachmentSource} onClose={onClose} />);

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });

    expect(onClose).not.toHaveBeenCalled();
  });
});

function ReviewHarness({
  onSave,
  onClose,
  initial = [],
}: {
  onSave?: ImageReviewBinding["onSave"];
  onClose(): void;
  initial?: ImageReviewComment[];
}) {
  const [comments, setComments] = React.useState(initial);
  const binding = React.useMemo(
    () => ({ comments, onChange: setComments, initialComments: initial, onSave }),
    [comments, initial, onSave],
  );
  return <AttachmentLightbox source={assistantImageSource} onClose={onClose} review={binding} />;
}
function addNote(text = "Move this button") {
  click(queryByTestId("add-review-note")!);
  const input = queryByTestId("image-review-comment") as HTMLTextAreaElement;
  act(() => {
    input.value = text;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

describe("explicit chat image review", () => {
  it("hides a pending note on a chat switch and restores it on return", () => {
    const close = vi.fn();
    const save = vi.fn().mockResolvedValue(undefined);
    const panel = (active: boolean) => (
      <RetainedPanelActivity active={active}>
        <ReviewHarness onSave={save} onClose={close} />
      </RetainedPanelActivity>
    );
    render(panel(true));
    addNote("Keep this note");
    render(panel(false));
    expect(queryByTestId("image-review-comment")).toBeNull();
    expect(close).not.toHaveBeenCalled();
    render(panel(true));
    expect((queryByTestId("image-review-comment") as HTMLTextAreaElement).value).toBe(
      "Keep this note",
    );
  });

  it("blocks duplicate saves and dismissal until persistence finishes", async () => {
    const pending = Promise.withResolvers<void>();
    const save = vi.fn(() => pending.promise);
    const close = vi.fn();
    render(<ReviewHarness onSave={save} onClose={close} />);
    addNote();
    click(queryByTestId("image-review-done")!);
    click(queryByTestId("image-review-done")!);
    click(queryByTestId("attachment-lightbox-backdrop")!);
    expect(save).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("saves the final unfinished comment once, only after Save to chat", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    render(<ReviewHarness onSave={save} onClose={close} />);
    addNote();
    expect(save).not.toHaveBeenCalled();
    await act(async () => click(queryByTestId("image-review-done")!));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toEqual([
      { id: expect.any(String), text: "Move this button", x: 0.3, y: 0.4 },
    ]);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("asks before discarding and lets the user keep editing", () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    render(<ReviewHarness onSave={save} onClose={close} />);
    addNote();
    click(queryByTestId("attachment-lightbox-backdrop")!);
    expect(document.body.textContent).toContain("Unsaved review");
    const keep = Array.from(document.querySelectorAll("button")).find(
      (entry) => entry.textContent === "Keep editing",
    );
    click(keep!);
    expect(document.body.textContent).not.toContain("Unsaved review");
    click(queryByTestId("attachment-lightbox-backdrop")!);
    const discard = Array.from(document.querySelectorAll("button")).find(
      (entry) => entry.textContent === "Discard",
    );
    click(discard!);
    expect(close).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });
  it("keeps comments and an actionable error after a failed save", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("Disk unavailable"))
      .mockResolvedValue(undefined);
    const close = vi.fn();
    render(<ReviewHarness onSave={save} onClose={close} />);
    addNote();
    await act(async () => click(queryByTestId("image-review-done")!));
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(queryByTestId("image-review-pin-1")).not.toBeNull();
    expect(close).not.toHaveBeenCalled();
    await act(async () => click(queryByTestId("image-review-done")!));
    expect(save).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("saves deletion of the last existing comment and allows unchanged reviews to close", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    const initial = [{ id: "old", x: 0.2, y: 0.3, text: "Old comment" }];
    render(<ReviewHarness initial={initial} onSave={save} onClose={close} />);
    click(queryByTestId("image-review-delete")!);
    await act(async () => click(queryByTestId("image-review-done")!));
    expect(save).toHaveBeenCalledWith([]);
    render(<ReviewHarness key="unchanged" initial={initial} onSave={save} onClose={close} />);
    click(queryByTestId("attachment-lightbox-backdrop")!);
    expect(close).toHaveBeenCalledTimes(2);
  });
  it("preserves ordinary composer review editing without an explicit submit callback", () => {
    const close = vi.fn();
    render(<ReviewHarness onClose={close} />);
    addNote();
    click(queryByTestId("image-review-done")!);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter to the comment editor while editing and completes composer review once closed", () => {
    const close = vi.fn();
    render(<ReviewHarness onClose={close} />);
    addNote("Check padding");

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(queryByTestId("image-review-comment")).not.toBeNull();
    expect(close).not.toHaveBeenCalled();

    click(queryByTestId("image-review-save")!);
    expect(queryByTestId("image-review-comment")).toBeNull();
    expect(queryByTestId("image-review-pin-1")).not.toBeNull();

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", repeat: true }));
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", shiftKey: true }));
    });
    expect(close).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("saves explicit reviews on Enter only when enabled and not confirming", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    render(<ReviewHarness onSave={save} onClose={close} />);

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(save).not.toHaveBeenCalled();

    addNote("Fix alignment");
    click(queryByTestId("image-review-save")!);
    expect(save).not.toHaveBeenCalled();

    click(queryByTestId("attachment-lightbox-backdrop")!);
    expect(document.body.textContent).toContain("Unsaved review");
    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(save).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("yields Enter to a button focused via keyboard, but still finishes after a pointer click", () => {
    const close = vi.fn();
    const initial = [{ id: "pin-1", x: 0.2, y: 0.3, text: "Existing" }];
    render(<ReviewHarness initial={initial} onClose={close} />);

    const pin = queryByTestId("image-review-pin-1")!;
    act(() => {
      pin.focus();
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(close).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new window.Event("pointerdown"));
      pin.focus();
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
