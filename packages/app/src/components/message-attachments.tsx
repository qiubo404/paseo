import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { TFunction } from "i18next";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata } from "@/attachments/types";
import { getAgentAttachmentPillContent } from "@/attachments/attachment-pill-content";
import { getSentWorkspaceFileSubtitle } from "@/attachments/workspace-file";
import { useDaemonUploadedImages } from "@/attachments/use-daemon-uploaded-image";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import {
  AttachmentFrame,
  AttachmentThumbnail,
  AttachmentThumbnailPlaceholder,
} from "@/components/attachment-pill";
import { CompactAttachments, type AttachmentEntry } from "@/components/compact-attachments";
import { contentEntry, fileKind } from "@/components/compact-attachments/entries";
import type { DaemonUploadedImageAttachment, UserMessageImageAttachment } from "@/types/stream";

function isDaemonUpload(image: UserMessageImageAttachment): image is DaemonUploadedImageAttachment {
  return image.storageType === "daemon-upload";
}

/**
 * A sent message's images and attachments: images render as square thumbnails without filenames,
 * while non-image attachments stay on `CompactAttachments`.
 */
export function CompactMessageAttachments({
  images,
  attachments,
  client,
  serverId,
  availableWidth,
  onOpenImage,
}: {
  images: readonly UserMessageImageAttachment[];
  attachments: readonly AgentAttachment[];
  client?: DaemonClient | null;
  serverId?: string;
  /** The room the line has inside the message's bubble; null until it is measured. */
  availableWidth: number | null;
  onOpenImage?: (metadata: AttachmentMetadata) => void;
}) {
  const { t } = useTranslation();
  const [viewedImage, setViewedImage] = useState<AttachmentMetadata | null>(null);
  const handleOpenImage = onOpenImage ?? setViewedImage;
  const viewedImageSource = useMemo<ImageLightboxSource | null>(
    () => (viewedImage ? { type: "attachment", metadata: viewedImage } : null),
    [viewedImage],
  );
  const closeViewer = useCallback(() => setViewedImage(null), []);
  const uploads = useMemo(() => images.filter(isDaemonUpload), [images]);
  const downloaded = useDaemonUploadedImages({ images: uploads, client, serverId });
  const resolvedImages = useMemo(() => {
    const downloadedById = new Map(uploads.map((upload, i) => [upload.id, downloaded[i]]));
    return images.map((image) => ({
      key: `image:${image.id}`,
      metadata: isDaemonUpload(image) ? (downloadedById.get(image.id) ?? null) : image,
    }));
  }, [downloaded, images, uploads]);
  const attachmentEntries = useMemo(
    () => attachments.map((attachment, index) => sentAttachmentEntry(attachment, index, t)),
    [attachments, t],
  );
  const openImageLabel = t("composer.attachments.openImage");

  const imageRow =
    resolvedImages.length > 0 ? (
      <View style={styles.imageRow} testID="message-image-attachments">
        {resolvedImages.map(({ key, metadata }) => (
          <SentMessageImageThumbnail
            key={key}
            metadata={metadata}
            openLabel={openImageLabel}
            onOpen={handleOpenImage}
          />
        ))}
      </View>
    ) : null;

  const compactRow =
    attachmentEntries.length > 0 ? (
      <CompactAttachments
        entries={attachmentEntries}
        availableWidth={availableWidth}
        onOpenImage={onOpenImage}
      />
    ) : null;

  return (
    <>
      {imageRow && compactRow ? (
        <View style={styles.mixed}>
          {imageRow}
          {compactRow}
        </View>
      ) : (
        (imageRow ?? compactRow)
      )}
      {onOpenImage ? null : <AttachmentLightbox source={viewedImageSource} onClose={closeViewer} />}
    </>
  );
}

function SentMessageImageThumbnail({
  metadata,
  openLabel,
  onOpen,
}: {
  metadata: AttachmentMetadata | null;
  openLabel: string;
  onOpen: (metadata: AttachmentMetadata) => void;
}) {
  const handlePress = useCallback(() => {
    if (metadata) onOpen(metadata);
  }, [metadata, onOpen]);
  if (!metadata) {
    return (
      <AttachmentFrame accessibilityLabel={openLabel}>
        <AttachmentThumbnailPlaceholder />
      </AttachmentFrame>
    );
  }
  return (
    <AttachmentFrame onPress={handlePress} accessibilityLabel={openLabel}>
      <AttachmentThumbnail metadata={metadata} />
    </AttachmentFrame>
  );
}

function sentAttachmentEntry(
  attachment: AgentAttachment,
  index: number,
  t: TFunction,
): AttachmentEntry {
  const pill = getAgentAttachmentPillContent(attachment, t);
  const key = `${attachment.type}:${"number" in attachment ? attachment.number : index}`;
  const closed = { open: null, openLabel: pill.title, onRemove: null, removeLabel: "" };
  // A workspace file reads as it did in the draft: its type, with its path for the list.
  const path = attachment.type === "text" ? getSentWorkspaceFileSubtitle(attachment) : null;
  if (path) {
    const kind = fileKind(pill.title);
    const type = kind.type === "file" ? kind.fileType : "";
    return contentEntry({ key, content: { ...pill, subtitle: path }, type, kind, ...closed });
  }
  if (attachment.type === "text") {
    const type = attachment.externalResource?.identifier.trim();
    return contentEntry({ key, content: pill, type, ...closed });
  }
  const kind =
    attachment.type === "uploaded_file"
      ? fileKind(pill.title, pill.subtitle)
      : { type: "other" as const, name: pill.title };
  return contentEntry({ key, content: pill, kind, ...closed });
}

const styles = StyleSheet.create((theme) => ({
  mixed: {
    minWidth: 0,
    gap: theme.spacing[2],
  },
  imageRow: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
}));
