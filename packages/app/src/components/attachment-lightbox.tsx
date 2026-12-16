import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { useImageReviewSubmission, type ImageReviewSaveState } from "./image-review-submission";
import { ReviewToolbar } from "./review-toolbar";
import { ImageReviewActions } from "./image-review-actions";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useImageReview } from "./image-review";
import type { ImageReviewBinding } from "@/attachments/image-review";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import { createPortal } from "react-dom";
import { Modal } from "@/components/ui/modal";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import X from "lucide-react-native/icons/x";
import { useTranslation } from "react-i18next";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  type AttachmentPreviewUrl,
  useAttachmentPreviewUrl,
} from "@/attachments/use-attachment-preview-url";
import { isWeb } from "@/constants/platform";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { SPACING } from "@/styles/theme";
import { WindowChromeRootRegion } from "@/utils/desktop-window";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { fitContentSize, type ViewportSize } from "@/components/zoomable-viewport/geometry";
import { getOverlayRoot, OverlayLayerProvider, useGlobalOverlayLayer } from "@/lib/overlay-root";
import { WindowSafeArea } from "@/window-layout";
import { Button } from "@/components/ui/button";

export type ImageLightboxSource =
  | { type: "attachment"; metadata: AttachmentMetadata }
  | { type: "uri"; uri: string; contentSize?: ViewportSize };

export interface ReviewNavigation {
  index: number;
  count: number;
  otherEdits: boolean;
  // Keep the controls in place while the next image loads and the viewport remeasures.
  layout: { frame?: ViewportSize };
  move(index: number): void;
}

interface AttachmentLightboxProps {
  navigation?: ReviewNavigation;
  source: ImageLightboxSource | null;
  review?: ImageReviewBinding;
  notice?: { message: string; onRetry?: () => void };
  onClose: () => void;
}

const REVIEW_ACTIONS_WIDTH = 104;
const WEB_NON_FOCUSABLE_TAB_INDEX = isWeb ? -1 : undefined;
const TAKES_TYPING = 'input, textarea, select, [contenteditable="true"]';
const ACTIVATES_ON_ENTER =
  'button, a[href], [role="button"], [role="link"], [role="tab"], [role="combobox"], [role="menuitem"]';
const PRIMARY_REVIEW_ACTION = '[data-testid="image-review-done"]';
const SECONDARY_REVIEW_ACTION =
  '[data-testid="image-review-close"], [data-testid="image-review-previous"], [data-testid="image-review-next"]';
const LIGHTBOX_VIEWPORT = {
  fit: { padding: SPACING[4], maxWidth: 960, maxHeight: 640 },
  toolbarPlacement: "top" as const,
};
const REVIEW_VIEWPORT = {
  fit: { padding: SPACING[2] },
  toolbarPlacement: "bottom" as const,
};

function isPlainKeyPress(event: KeyboardInputEvent): boolean {
  return !event.isComposing && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey;
}

function shouldYieldEnterToFocusedElement(keyboardFocused: boolean): boolean {
  if (!isWeb || typeof document === "undefined") return false;
  const focused = document.activeElement;
  if (!focused) return false;
  if (focused.closest(TAKES_TYPING)) return true;
  if (focused.closest(PRIMARY_REVIEW_ACTION)) return false;
  if (focused.closest(SECONDARY_REVIEW_ACTION)) return true;
  return keyboardFocused && Boolean(focused.closest(ACTIVATES_ON_ENTER));
}

function canSubmitReviewWithEnter(input: {
  review?: ImageReviewBinding;
  navigation?: ReviewNavigation;
  isEditing: boolean;
  failed: boolean;
  dirty: boolean;
  saveKind: ImageReviewSaveState["kind"];
}): boolean {
  const { review, navigation, isEditing, failed, dirty, saveKind } = input;
  if (!review || isEditing || saveKind === "saving" || saveKind === "confirm") return false;
  return navigation ? !failed : !review.onSave || dirty;
}

function imageDestination({ index, count }: ReviewNavigation, key: string) {
  switch (key) {
    case "ArrowLeft":
      return index - 1;
    case "ArrowRight":
      return index + 1;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
function useImageNavigation({
  navigation,
  flush,
  submission,
  canSubmit,
  isEditing,
  cancel,
  open,
  sourceKey,
  modalLayer,
}: {
  navigation?: ReviewNavigation;
  flush(): void;
  submission: ReturnType<typeof useImageReviewSubmission>;
  canSubmit: boolean;
  isEditing: boolean;
  cancel(): void;
  open: boolean;
  sourceKey: string | null;
  modalLayer: number;
}) {
  const { state: saveState, close, save } = submission;
  const scopeRef = useRef<HTMLElement | null>(null);
  const pointerActiveRef = useRef(false);
  const keyboardFocusedRef = useRef(false);

  useEffect(() => {
    keyboardFocusedRef.current = false;
  }, [open, sourceKey, isEditing]);

  useEffect(() => {
    if (!open || !isWeb || typeof window === "undefined" || typeof document === "undefined") return;
    let releaseTimer: ReturnType<typeof setTimeout> | null = null;
    const onPointerDown = () => {
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      pointerActiveRef.current = true;
      keyboardFocusedRef.current = false;
    };
    const onPointerRelease = () => {
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => {
        pointerActiveRef.current = false;
        releaseTimer = null;
      }, 0);
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      const scope = scopeRef.current;
      if (
        scope &&
        typeof Element !== "undefined" &&
        target instanceof Element &&
        scope.contains(target) &&
        target.closest(ACTIVATES_ON_ENTER)
      ) {
        keyboardFocusedRef.current = !pointerActiveRef.current;
        return;
      }
      keyboardFocusedRef.current = false;
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerRelease, true);
    window.addEventListener("pointercancel", onPointerRelease, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerRelease, true);
      window.removeEventListener("pointercancel", onPointerRelease, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [open]);

  const go = useCallback(
    (index: number) => {
      if (
        !navigation ||
        index < 0 ||
        index >= navigation.count ||
        index === navigation.index ||
        saveState.kind === "saving" ||
        saveState.kind === "confirm"
      )
        return;
      flush();
      navigation.move(index);
    },
    [navigation, saveState.kind, flush],
  );
  const handleOverlayKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key === "Enter") {
        if (
          !canSubmit ||
          event.repeat ||
          !isPlainKeyPress(event) ||
          shouldYieldEnterToFocusedElement(keyboardFocusedRef.current)
        )
          return false;
        event.preventDefault();
        event.stopPropagation();
        save();
        return true;
      }
      if (event.key !== "Escape") {
        if (!navigation || navigation.count < 2 || isEditing || !isPlainKeyPress(event))
          return false;
        const dest = imageDestination(navigation, event.key);
        if (dest === null) return false;
        event.preventDefault();
        event.stopPropagation();
        go(dest);
        return true;
      }
      event.preventDefault();
      event.stopPropagation();
      if (submission.state.kind === "confirm") submission.keepEditing();
      else if (isEditing) cancel();
      else close();
      return true;
    },
    [canSubmit, close, save, isEditing, cancel, submission, navigation, go],
  );
  const overlayKeys = useMemo(() => {
    const keys = ["Escape"];
    if (canSubmit) keys.push("Enter");
    if (navigation && navigation.count > 1 && !isEditing) {
      keys.push("ArrowLeft", "ArrowRight", "Home", "End");
    }
    return keys;
  }, [canSubmit, navigation, isEditing]);
  const overlayHandle = useOverlayRegistration({
    keys: overlayKeys,
    active: open,
    layer: modalLayer,
    onKeyDown: handleOverlayKeyDown,
  });
  const setOverlayRef = useCallback(
    (node: unknown) => {
      scopeRef.current =
        isWeb && typeof HTMLElement !== "undefined" && node instanceof HTMLElement ? node : null;
      overlayHandle.ref(node);
    },
    [overlayHandle],
  );
  useLayoutEffect(() => {
    if (!open || !isWeb || typeof document === "undefined") return;
    const scope = scopeRef.current;
    if (scope && !scope.contains(document.activeElement)) {
      scope.focus({ preventScroll: true });
    }
  }, [open, sourceKey]);

  return { overlayRef: setOverlayRef, go };
}

function useLightboxImage(source: ImageLightboxSource | null) {
  const metadata = source?.type === "attachment" ? source.metadata : null;
  const attachmentPreview = useAttachmentPreviewUrl(metadata);
  const image: AttachmentPreviewUrl =
    source?.type === "uri" ? { status: "ready", url: source.uri } : attachmentPreview;
  const url = image.status === "ready" ? image.url : null;
  const contentSize = source?.type === "uri" ? source.contentSize : undefined;
  const sourceKey = source ? (metadata?.id ?? url) : null;
  return { metadata, image, url, contentSize, sourceKey };
}

export function AttachmentLightbox({
  source,
  onClose,
  review,
  notice,
  navigation,
}: AttachmentLightboxProps) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const [saveState, setSaveState] = useState<ImageReviewSaveState>({ kind: "editing" });
  const { metadata, image, url, contentSize, sourceKey } = useLightboxImage(source);
  const imageReview = useImageReview({
    binding: review,
    sourceKey,
    disabled: saveState.kind === "saving",
  });
  const submission = useImageReviewSubmission({
    state: saveState,
    setState: setSaveState,
    binding: review,
    sourceKey,
    comments: imageReview.comments,
    flush: imageReview.save,
    otherEdits: navigation?.otherEdits,
    onClose,
  });
  const { close } = submission;
  const { isEditing, cancel } = imageReview;
  const [errored, setErrored] = useState(false);
  const failed = errored || image.status === "failed";
  const panelActive = useRetainedPanelActive();
  const open = (source !== null || Boolean(navigation)) && panelActive;
  const modalLayer = useGlobalOverlayLayer("modal", open);
  const [imageSize, setImageSize] = useState<ViewportSize | null>(null);
  const [availableSize, setAvailableSize] = useState<ViewportSize | null>(null);

  useEffect(() => {
    setErrored(false);
    setImageSize(null);
  }, [metadata?.id, url]);

  // The image belongs to the panel that opened it and closes for good when that panel leaves the
  // screen. On web the Modal portals out of the hidden panel, and the hidden chat is frozen on the
  // next commit, so the lightbox must also unmount in this inactive commit (see MenuSurface).
  // A pending review stays with its original panel so switching chats cannot discard edits.
  const { dirty } = submission;
  useEffect(() => {
    const retainReview =
      isEditing || dirty || navigation?.otherEdits || saveState.kind === "saving";
    if ((source || navigation) && !panelActive && !retainReview) onClose();
  }, [onClose, panelActive, isEditing, dirty, saveState.kind, source, navigation]);

  const canSubmit = canSubmitReviewWithEnter({
    review,
    navigation,
    isEditing,
    failed,
    dirty,
    saveKind: saveState.kind,
  });
  const { overlayRef, go } = useImageNavigation({
    navigation,
    flush: imageReview.save,
    submission,
    canSubmit,
    isEditing,
    cancel,
    open,
    sourceKey,
    modalLayer,
  });
  const inReview = Boolean(review || navigation);
  const actionsWidth = useMemo(() => {
    if (compact) return 0;
    if (navigation) return REVIEW_ACTIONS_WIDTH;
    return review?.onSave ? 160 : REVIEW_ACTIONS_WIDTH;
  }, [compact, review?.onSave, navigation]);
  const [previousFrame] = useState(() => navigation?.layout.frame);
  const fitted = useMemo(() => {
    if (!inReview || !imageSize || !availableSize) return previousFrame;
    return fitContentSize(
      imageSize,
      {
        width: Math.max(0, availableSize.width - SPACING[8] * 2 - actionsWidth * 2),
        height: Math.max(0, availableSize.height - SPACING[8] * 2 - (compact ? 128 : 0)),
      },
      REVIEW_VIEWPORT.fit,
    );
  }, [availableSize, imageSize, inReview, actionsWidth, compact, previousFrame]);
  useEffect(() => {
    if (navigation && fitted) navigation.layout.frame = fitted;
  }, [navigation, fitted]);
  const frameStyle = useMemo(() => {
    if (!inReview) return styles.root;
    if (!fitted) return styles.reviewFrame;
    return [
      styles.reviewFrame,
      {
        paddingHorizontal: actionsWidth,
        marginTop: compact ? 128 : 0,
        width: fitted.width + REVIEW_VIEWPORT.fit.padding * 2 + actionsWidth * 2,
        height: fitted.height + REVIEW_VIEWPORT.fit.padding * 2,
      },
    ];
  }, [fitted, inReview, actionsWidth, compact]);
  const actions = useMemo(
    () =>
      inReview
        ? []
        : [
            {
              icon: X,
              label: t("message.attachments.closeImage"),
              onPress: close,
              testID: "attachment-lightbox-close",
            },
          ],
    [close, inReview, t],
  );

  const handleImageError = useCallback(() => setErrored(true), []);

  if (!open) {
    return null;
  }

  const viewportOptions = inReview ? REVIEW_VIEWPORT : LIGHTBOX_VIEWPORT;
  let imageContent: ReactNode = null;
  if (failed)
    imageContent = <Text style={styles.errorText}>{t("message.attachments.imageLoadFailed")}</Text>;
  else if (url)
    imageContent = (
      <ZoomableImage
        {...viewportOptions}
        accessibilityLabel={t("composer.attachments.openImage")}
        actions={actions}
        renderOverlay={imageReview.renderOverlay}
        onContentPress={imageReview.onContentPress}
        contentSize={contentSize}
        onContentSizeResolved={setImageSize}
        onError={handleImageError}
        onPressOutsideContent={close}
        style={styles.imageViewport}
        testID="attachment-lightbox"
        uri={url}
      />
    );

  const imageFrame = (
    <View pointerEvents="box-none" style={frameStyle}>
      {imageContent}
      {navigation ? (
        <ReviewToolbar
          navigation={navigation}
          go={go}
          submission={submission}
          onDiscard={onClose}
          ready={Boolean(review) && !failed}
          compact={compact}
        />
      ) : (
        <LightboxReviewActions review={review} submission={submission} onClose={onClose} />
      )}
    </View>
  );
  const viewer = (
    <View ref={overlayRef} tabIndex={WEB_NON_FOCUSABLE_TAB_INDEX} style={styles.root}>
      <Pressable
        testID="attachment-lightbox-backdrop"
        tabIndex={WEB_NON_FOCUSABLE_TAB_INDEX}
        accessibilityRole="button"
        accessibilityLabel={t("message.attachments.dismissImage")}
        onPress={close}
        style={styles.backdrop}
      />
      <LightboxContentArea review={inReview} onAvailableSize={setAvailableSize}>
        {imageFrame}
        <LightboxNotice notice={notice} />
      </LightboxContentArea>
    </View>
  );
  return (
    <LightboxOverlay webReview={isWeb && inReview} modalLayer={modalLayer} close={close}>
      {viewer}
    </LightboxOverlay>
  );
}

function LightboxOverlay({
  webReview,
  modalLayer,
  close,
  children,
}: {
  webReview: boolean;
  modalLayer: number;
  close: () => void;
  children: ReactNode;
}) {
  const content = (
    <View style={styles.root}>
      {/* The modal draws over the whole window: its insets are the window's, not the ones left
            where the image was opened (inside a sheet tab, the bottom one is already spent). */}
      <WindowSafeArea>
        <WindowChromeRootRegion corners="both">{children}</WindowChromeRootRegion>
      </WindowSafeArea>
    </View>
  );
  if (webReview) {
    return createPortal(
      <OverlayLayerProvider layer={modalLayer}>
        <View role="dialog" aria-modal style={[styles.webOverlay, { zIndex: modalLayer }]}>
          {content}
        </View>
      </OverlayLayerProvider>,
      getOverlayRoot(),
    );
  }
  return (
    <Modal transparent animationType="fade" statusBarTranslucent visible onRequestClose={close}>
      {content}
    </Modal>
  );
}

function LightboxContentArea({
  children,
  review,
  onAvailableSize,
}: {
  children: ReactNode;
  review: boolean;
  onAvailableSize(size: ViewportSize): void;
}) {
  // The modal owns its safe area; the opener may already have consumed its insets.
  const insets = useSafeAreaInsets();
  const contentLayerStyle = useMemo(() => {
    const inset = review ? SPACING[8] : 0;
    return [
      styles.contentLayer,
      {
        paddingTop: insets.top + inset,
        paddingRight: insets.right + inset,
        paddingBottom: insets.bottom + inset,
        paddingLeft: insets.left + inset,
      },
    ];
  }, [insets.bottom, insets.left, insets.right, insets.top, review]);
  const handleViewportLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      onAvailableSize({
        width: width - insets.left - insets.right,
        height: height - insets.top - insets.bottom,
      });
    },
    [insets.bottom, insets.left, insets.right, insets.top, onAvailableSize],
  );
  return (
    <View pointerEvents="box-none" style={contentLayerStyle} onLayout={handleViewportLayout}>
      {children}
    </View>
  );
}

function LightboxReviewActions({
  review,
  submission,
  onClose,
}: {
  review: ImageReviewBinding | undefined;
  submission: ReturnType<typeof useImageReviewSubmission>;
  onClose(): void;
}) {
  const compact = useIsCompactFormFactor();
  const width = review?.onSave ? 160 : REVIEW_ACTIONS_WIDTH;
  const layoutStyle = useMemo(
    () => [
      styles.reviewActions,
      { width: compact ? ("100%" as const) : width, top: compact ? -128 : 0 },
    ],
    [compact, width],
  );
  if (!review) return null;
  return (
    <View style={layoutStyle}>
      <ImageReviewActions
        explicitSave={Boolean(review.onSave)}
        state={submission.state}
        dirty={submission.dirty}
        onSave={submission.save}
        onClose={submission.close}
        onDiscard={onClose}
        onContinue={submission.keepEditing}
      />
    </View>
  );
}

function LightboxNotice({ notice }: { notice: AttachmentLightboxProps["notice"] }) {
  const { t } = useTranslation();
  if (!notice) return null;
  return (
    <View style={styles.notice}>
      <Text style={styles.noticeText}>{notice.message}</Text>
      {notice.onRetry ? (
        <Button variant="outline" size="sm" onPress={notice.onRetry}>
          {t("common.actions.retry")}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  webOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    pointerEvents: "auto",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.9)",
  },
  contentLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "center",
  },
  reviewFrame: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
    width: "100%",
    alignSelf: "center",
    flexDirection: "row",
    // Equal gutters keep the image itself centered, with controls in the right gutter.
    paddingHorizontal: REVIEW_ACTIONS_WIDTH,
  },
  reviewActions: {
    position: "absolute",
    top: 0,
    right: 0,
    width: REVIEW_ACTIONS_WIDTH,
    padding: theme.spacing[3],
  },
  notice: {
    position: "absolute",
    top: SPACING[8],
    alignSelf: "center",
    maxWidth: "90%",
    gap: SPACING[2],
    padding: SPACING[3],
    borderRadius: SPACING[2],
    backgroundColor: theme.colors.surface1,
  },
  noticeText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  imageViewport: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    alignSelf: "stretch",
  },
  errorText: {
    flex: 1,
    alignSelf: "center",
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));
