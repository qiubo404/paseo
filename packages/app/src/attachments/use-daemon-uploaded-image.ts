import { useEffect, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createAssistantImageAcquisitionCache } from "@/assistant-image/acquisition-cache";
import {
  retainAttachmentForGarbageCollection,
  retainPinnedUploadAttachmentId,
} from "@/attachments/gc-retention";
import { findExistingAttachment, persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { buildDaemonUploadAttachmentId } from "@/attachments/utils";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import type { DaemonUploadedImageAttachment } from "@/types/stream";

const uploadedImageCache = createAssistantImageAcquisitionCache<AttachmentMetadata>({
  capacity: 200,
  onRetain: (attachment) => retainAttachmentForGarbageCollection(attachment.id),
});

function buildCacheKey(serverId: string | undefined, image: DaemonUploadedImageAttachment): string {
  return [serverId ?? "local", image.id, image.path].join("\u0000");
}

export function acquireUploadedImage({
  image,
  client,
  serverId,
}: {
  image: DaemonUploadedImageAttachment;
  client: Pick<DaemonClient, "readFile">;
  serverId?: string;
}) {
  const cacheKey = buildCacheKey(serverId, image);
  const target = resolveFilePreviewReadTarget({ path: image.path });
  if (!target) {
    return null;
  }

  const localId = buildDaemonUploadAttachmentId(serverId, image.id);
  return uploadedImageCache.acquireRetained(cacheKey, async () => {
    const existing = await findExistingAttachment({
      id: localId,
      mimeType: image.mimeType,
      fileName: image.fileName,
    });
    if (
      existing &&
      (image.size <= 0 || existing.byteSize == null || existing.byteSize === image.size)
    ) {
      void retainPinnedUploadAttachmentId(existing.id);
      return existing;
    }
    const file = await client.readFile(target.cwd, target.path);
    const persisted = await persistAttachmentFromBytes({
      id: localId,
      bytes: file.bytes,
      mimeType: image.mimeType || file.mime,
      fileName: image.fileName,
    });
    void retainPinnedUploadAttachmentId(persisted.id);
    return persisted;
  });
}

/**
 * Loads a daemon-stored uploaded image through `client.readFile` (binary chunked stream),
 * persists it into the local attachment store, and retains it in a bounded LRU cache so
 * timeline reloads and cross-device views render thumbnails and lightbox previews cleanly.
 */
export function useDaemonUploadedImage(input: {
  image: DaemonUploadedImageAttachment;
  client?: Pick<DaemonClient, "readFile"> | null;
  serverId?: string;
}): AttachmentMetadata | null {
  const { image, client, serverId } = input;
  const { id, fileName, mimeType, path, size } = image;
  const cacheKey = buildCacheKey(serverId, image);
  const [resolved, setResolved] = useState<{ key: string; metadata: AttachmentMetadata } | null>(
    null,
  );

  useEffect(() => {
    if (!client) {
      return;
    }
    const retained = acquireUploadedImage({
      image: { storageType: "daemon-upload", id, fileName, mimeType, path, size },
      client,
      serverId,
    });
    if (!retained) return;
    let cancelled = false;
    void retained.promise
      .then((metadata) => {
        if (!cancelled) {
          setResolved({ key: cacheKey, metadata });
        }
        return undefined;
      })
      .catch((error) => {
        console.warn("[attachments] Failed to load uploaded user message image", {
          id,
          path,
          error,
        });
      });

    return () => {
      cancelled = true;
      retained.release();
    };
  }, [cacheKey, client, id, fileName, mimeType, path, size, serverId]);

  return resolved?.key === cacheKey ? resolved.metadata : null;
}
