import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { TFunction } from "i18next";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import {
  getAgentAttachmentPillContent,
  getFilePillContent,
  getForgeItemPillContent,
  getForgeItemReference,
  getWorkspaceFilePillContent,
  type AttachmentPillContent,
} from "@/attachments/attachment-pill-content";
import { useDaemonUploadedImages } from "@/attachments/use-daemon-uploaded-image";
import {
  AttachmentPill,
  AttachmentThumbnail,
  AttachmentThumbnailPlaceholder,
} from "@/components/attachment-pill";
import { CompactAttachments, type AttachmentEntry } from "@/components/compact-attachments";
import {
  contentEntry,
  fileKind,
  type AttachmentEntryActions,
} from "@/components/compact-attachments/entries";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { getWorkspaceFileAttachmentKey } from "@/attachments/workspace-file";
import { getAttachmentKey } from "@/composer/attachments/workspace-cleanup";
import { getPluginResourcePillContent } from "@/plugins/attachments/pill";
import { useInstalledPlugins } from "@/plugins/registry";
import type { InstalledPlugin } from "@/plugins/types";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

export interface ComposerPendingFile {
  id: number;
  fileName: string;
}

export interface ComposerAttachmentLabels {
  openImage: string;
  removeImage: string;
  removeFile: string;
  openGithub: (kind: string, numberLabel: string) => string;
  removeGithub: (kind: string, numberLabel: string) => string;
}

interface ComposerCompactAttachmentsProps {
  serverId: string;
  attachments: readonly ComposerAttachment[];
  pendingFiles: readonly ComposerPendingFile[];
  /** The glyph a file shows while it uploads. */
  pendingIcon: ReactElement;
  isComposerLocked: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onOpenImage?: (metadata: AttachmentMetadata) => void;
  onRemove: (index: number) => void;
  labels: ComposerAttachmentLabels;
}

interface ComposerImageThumbnailItem {
  key: string;
  index: number;
  metadata: AttachmentMetadata | null;
  attachment: ComposerAttachment;
  badge?: number;
}

/**
 * The composer's draft attachments: images render as square thumbnails without filenames, while
 * non-image attachments stay on `CompactAttachments`.
 */
export function ComposerCompactAttachments(props: ComposerCompactAttachmentsProps) {
  const { images, entries } = useComposerAttachmentItems(props);
  return (
    <View style={styles.tray} testID="composer-attachment-tray">
      {images.length > 0 ? (
        <View style={styles.imageRow}>
          {images.map((item) => (
            <ComposerImageThumbnailPill
              key={item.key}
              item={item}
              disabled={props.isComposerLocked}
              onOpen={props.onOpen}
              onOpenImage={props.onOpenImage}
              onRemove={props.onRemove}
              openLabel={props.labels.openImage}
              removeLabel={props.labels.removeImage}
            />
          ))}
        </View>
      ) : null}
      {entries.length > 0 ? (
        <CompactAttachments
          entries={entries}
          disabled={props.isComposerLocked}
          listPlacement="top-start"
          onOpenImage={props.onOpenImage}
        />
      ) : null}
    </View>
  );
}

function ComposerImageThumbnailPill({
  item,
  disabled,
  onOpen,
  onOpenImage,
  onRemove,
  openLabel,
  removeLabel,
}: {
  item: ComposerImageThumbnailItem;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onOpenImage?: (metadata: AttachmentMetadata) => void;
  onRemove: (index: number) => void;
  openLabel: string;
  removeLabel: string;
}) {
  const { attachment, index, metadata, badge } = item;
  const handleOpen = useCallback(() => {
    if (!metadata) return;
    if (onOpenImage) {
      onOpenImage(metadata);
      return;
    }
    onOpen(attachment.kind === "image" ? attachment : { kind: "image", metadata });
  }, [attachment, metadata, onOpen, onOpenImage]);
  const handleRemove = useCallback(() => onRemove(index), [index, onRemove]);

  return (
    <AttachmentPill
      testID="composer-image-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={openLabel}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
      openDisabled={metadata === null}
    >
      {metadata ? <AttachmentThumbnail metadata={metadata} /> : <AttachmentThumbnailPlaceholder />}
      {badge ? (
        <Text testID="image-review-count" style={styles.imageReviewCount}>
          {badge}
        </Text>
      ) : null}
    </AttachmentPill>
  );
}

type UploadedImageWire = Extract<AgentAttachment, { type: "uploaded_file" }>;

/** An image taken back from a queued message, which the host still holds. */
function restoredUploadedImage(attachment: ComposerAttachment): UploadedImageWire | null {
  if (attachment.kind !== "agent_attachment") return null;
  const wire = attachment.attachment;
  return wire.type === "uploaded_file" && wire.role === "image" ? wire : null;
}

function useComposerAttachmentItems({
  serverId,
  attachments,
  pendingFiles,
  pendingIcon,
  onOpen,
  onRemove,
  labels,
}: ComposerCompactAttachmentsProps): {
  images: ComposerImageThumbnailItem[];
  entries: AttachmentEntry[];
} {
  const { t } = useTranslation();
  const plugins = useInstalledPlugins();
  const client = useHostRuntimeClient(serverId);
  const restoredUploads = useMemo(
    () => attachments.flatMap((attachment) => restoredUploadedImage(attachment) ?? []),
    [attachments],
  );
  const restoredImages = useMemo(
    () =>
      restoredUploads.map((upload) => ({
        id: upload.id,
        fileName: upload.fileName,
        mimeType: upload.mimeType,
        size: upload.size,
        path: upload.path,
        storageType: "daemon-upload" as const,
      })),
    [restoredUploads],
  );
  const restoredMetadata = useDaemonUploadedImages({ images: restoredImages, client, serverId });

  return useMemo(() => {
    const downloaded = new Map(
      restoredUploads.map((upload, i) => [upload.id, restoredMetadata[i]]),
    );
    const images: ComposerImageThumbnailItem[] = [];
    const entries: AttachmentEntry[] = [];

    attachments.forEach((attachment, index) => {
      if (attachment.kind === "image") {
        images.push({
          key: `image:${attachment.metadata.id}`,
          index,
          metadata: attachment.metadata,
          attachment,
          badge: attachment.comments?.length || undefined,
        });
        return;
      }
      const upload = restoredUploadedImage(attachment);
      if (upload) {
        images.push({
          key: `restored:${upload.id}`,
          index,
          metadata: downloaded.get(upload.id) ?? null,
          attachment,
        });
        return;
      }
      entries.push(
        describeComposerAttachment({
          serverId,
          attachment,
          plugins,
          labels,
          t,
          index,
          open: () => onOpen(attachment),
          remove: () => onRemove(index),
        }),
      );
    });

    const uploading = pendingFiles.map(
      (file): AttachmentEntry => ({
        key: `pending:${file.id}`,
        lead: { type: "icon", icon: pendingIcon },
        title: file.fileName,
        type: "",
        kind: fileKind(file.fileName),
        open: null,
        openLabel: file.fileName,
        onRemove: null,
        removeLabel: "",
        testID: "composer-pending-file-attachment",
      }),
    );

    return {
      images,
      entries: [...entries, ...uploading],
    };
  }, [
    attachments,
    labels,
    onOpen,
    onRemove,
    pendingFiles,
    pendingIcon,
    plugins,
    restoredMetadata,
    restoredUploads,
    serverId,
    t,
  ]);
}

interface DescribeComposerAttachmentInput {
  serverId: string;
  attachment: Exclude<ComposerAttachment, { kind: "image" }>;
  plugins: readonly InstalledPlugin[];
  labels: ComposerAttachmentLabels;
  t: TFunction;
  index: number;
  open: () => void;
  remove: () => void;
}

function describeComposerAttachment(input: DescribeComposerAttachmentInput): AttachmentEntry {
  const { serverId, attachment, plugins, labels, t, index, open, remove } = input;
  const call = { type: "call", run: open } as const;

  if (attachment.kind === "file") {
    const content = getFilePillContent(attachment.attachment.fileName, t);
    return contentEntry({
      key: `file:${attachment.attachment.id}`,
      content,
      kind: fileKind(content.title, content.subtitle),
      open: null,
      openLabel: content.title,
      onRemove: remove,
      removeLabel: labels.removeFile,
      testID: "composer-file-attachment-pill",
    });
  }
  if (attachment.kind === "workspace_file") {
    const content = getWorkspaceFilePillContent(attachment);
    const kind = fileKind(content.title);
    const key = `workspace-file:${getWorkspaceFileAttachmentKey(attachment)}`;
    return contentEntry({
      key,
      content,
      // The path is for the list; beside the name a chip shows only what kind of file it is.
      type: kind.type === "file" ? kind.fileType : "",
      kind,
      open: null,
      openLabel: content.title,
      onRemove: remove,
      removeLabel: labels.removeFile,
      testID: "composer-workspace-file-attachment-pill",
    });
  }
  if (composerWorkspaceAttachment.is(attachment)) {
    const { content, openLabel, removeLabel, testID } = composerWorkspaceAttachment.describe(
      attachment,
      t,
    );
    return contentEntry({
      key: `workspace:${getAttachmentKey(attachment)}`,
      content,
      open: call,
      openLabel,
      onRemove: remove,
      removeLabel,
      testID,
    });
  }
  if (attachment.kind === "agent_attachment") {
    const wire = attachment.attachment;
    const content = getAgentAttachmentPillContent(wire, t);
    return contentEntry({
      key: `restored:${wire.type}:${index}`,
      content,
      open: call,
      openLabel: content.title,
      onRemove: remove,
      removeLabel: t("composer.attachments.removeAttachment"),
      testID: "composer-restored-attachment-pill",
    });
  }
  if (attachment.kind === "plugin_resource") {
    const plugin =
      plugins.find(
        (candidate) => candidate.serverId === serverId && candidate.id === attachment.pluginId,
      ) ?? null;
    return pluginEntry({ attachment, plugin, labels, open: call, remove });
  }
  const { kindLabel, numberLabel } = getForgeItemReference(attachment.item);
  return contentEntry({
    key: `${attachment.item.kind}:${attachment.item.number}`,
    content: getForgeItemPillContent(attachment.item),
    open: call,
    openLabel: labels.openGithub(kindLabel, numberLabel),
    onRemove: remove,
    removeLabel: labels.removeGithub(kindLabel, numberLabel),
    testID: "composer-github-attachment-pill",
  });
}

function pluginEntry(input: {
  attachment: Extract<ComposerAttachment, { kind: "plugin_resource" }>;
  plugin: InstalledPlugin | null;
  labels: ComposerAttachmentLabels;
  open: AttachmentEntryActions["open"];
  remove: () => void;
}): AttachmentEntry {
  const { attachment, plugin, labels, open, remove } = input;
  const content: AttachmentPillContent & { sourceTitle: string } = getPluginResourcePillContent(
    attachment,
    plugin,
  );
  return contentEntry({
    key: `${attachment.pluginId}:${attachment.sourceId}:${attachment.item.id}`,
    content,
    // The chip names the item and its identifier; the source's title is in the list's detail.
    type: attachment.item.identifier.trim(),
    open,
    openLabel: labels.openGithub(content.sourceTitle, attachment.item.identifier),
    onRemove: remove,
    removeLabel: labels.removeGithub(content.sourceTitle, attachment.item.identifier),
    testID: "composer-plugin-resource-attachment-pill",
  });
}

const styles = StyleSheet.create((theme) => ({
  tray: {
    gap: theme.spacing[2],
  },
  imageRow: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  imageReviewCount: {
    position: "absolute",
    right: 0,
    bottom: 0,
    backgroundColor: theme.colors.accent,
    color: theme.colors.accentForeground,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.sm,
  },
}));
