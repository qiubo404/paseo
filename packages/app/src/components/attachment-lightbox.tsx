import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { useImageReviewSubmission, type ImageReviewSaveState } from "./image-review-submission";
import { ImageReviewActions } from "./image-review-actions";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useImageReview } from "./image-review";
import type { ImageReviewBinding } from "@/attachments/image-review";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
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

interface AttachmentLightboxProps {
  source: ImageLightboxSource | null;
  review?: ImageReviewBinding;
  notice?: { message: string; onRetry?: () => void };
  onClose: () => void;
}

const REVIEW_ACTIONS_WIDTH = 104;
const WEB_NON_FOCUSABLE_TAB_INDEX = isWeb ? -1 : undefined;
const LIGHTBOX_VIEWPORT = {
  fit: { padding: SPACING[4], maxWidth: 960, maxHeight: 640 },
  toolbarPlacement: "top" as const,
};
const REVIEW_VIEWPORT = {
  fit: { padding: SPACING[2] },
  toolbarPlacement: "bottom" as const,
};

export function AttachmentLightbox({ source, onClose, review, notice }: AttachmentLightboxProps) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const [saveState, setSaveState] = useState<ImageReviewSaveState>({ kind: "editing" });
  const metadata = source?.type === "attachment" ? source.metadata : null;
  const attachmentPreview = useAttachmentPreviewUrl(metadata);
  const image: AttachmentPreviewUrl =
    source?.type === "uri" ? { status: "ready", url: source.uri } : attachmentPreview;
  const url = image.status === "ready" ? image.url : null;
  const contentSize = source?.type === "uri" ? source.contentSize : undefined;
  const sourceKey = source ? (metadata?.id ?? url) : null;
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
    onClose,
  });
  const { close } = submission;
  const { isEditing, cancel } = imageReview;
  const [errored, setErrored] = useState(false);
  const failed = errored || image.status === "failed";
  const panelActive = useRetainedPanelActive();
  const open = source !== null && panelActive;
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
    const retainReview = isEditing || dirty || saveState.kind === "saving";
    if (source !== null && !panelActive && !retainReview) onClose();
  }, [onClose, panelActive, isEditing, dirty, saveState.kind, source]);

  const handleOverlayKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      event.stopPropagation();
      if (submission.state.kind === "confirm") submission.keepEditing();
      else if (isEditing) cancel();
      else close();
      return true;
    },
    [close, isEditing, cancel, submission],
  );
  const overlayHandle = useOverlayRegistration({
    keys: ["Escape"],
    active: open,
    layer: modalLayer,
    onKeyDown: handleOverlayKeyDown,
  });

  const actionsWidth = useMemo(() => {
    if (compact) return 0;
    return review?.onSave ? 160 : REVIEW_ACTIONS_WIDTH;
  }, [compact, review?.onSave]);
  const frameStyle = useMemo(() => {
    if (!review) return styles.root;
    if (!imageSize || !availableSize) return styles.reviewFrame;
    const fitted = fitContentSize(
      imageSize,
      {
        width: Math.max(0, availableSize.width - SPACING[8] * 2 - actionsWidth * 2),
        height: Math.max(0, availableSize.height - SPACING[8] * 2 - (compact ? 128 : 0)),
      },
      REVIEW_VIEWPORT.fit,
    );
    return [
      styles.reviewFrame,
      {
        paddingHorizontal: actionsWidth,
        marginTop: compact ? 128 : 0,
        width: fitted.width + REVIEW_VIEWPORT.fit.padding * 2 + actionsWidth * 2,
        height: fitted.height + REVIEW_VIEWPORT.fit.padding * 2,
      },
    ];
  }, [availableSize, imageSize, review, actionsWidth, compact]);
  const actions = useMemo(
    () =>
      review
        ? []
        : [
            {
              icon: X,
              label: t("message.attachments.closeImage"),
              onPress: close,
              testID: "attachment-lightbox-close",
            },
          ],
    [close, review, t],
  );

  const handleImageError = useCallback(() => setErrored(true), []);

  if (!open) {
    return null;
  }

  const viewportOptions = review ? REVIEW_VIEWPORT : LIGHTBOX_VIEWPORT;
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
      <LightboxReviewActions review={review} submission={submission} onClose={onClose} />
    </View>
  );
  const viewer = (
    <View ref={overlayHandle.ref} tabIndex={WEB_NON_FOCUSABLE_TAB_INDEX} style={styles.root}>
      <Pressable
        testID="attachment-lightbox-backdrop"
        tabIndex={WEB_NON_FOCUSABLE_TAB_INDEX}
        accessibilityRole="button"
        accessibilityLabel={t("message.attachments.dismissImage")}
        onPress={close}
        style={styles.backdrop}
      />
      <LightboxContentArea review={Boolean(review)} onAvailableSize={setAvailableSize}>
        {imageFrame}
        <LightboxNotice notice={notice} />
      </LightboxContentArea>
    </View>
  );
  return (
    <LightboxOverlay webReview={isWeb && Boolean(review)} modalLayer={modalLayer} close={close}>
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
