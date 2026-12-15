import { useCallback, useState, type ReactNode } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createAssistantImageOccurrenceKey } from "@/assistant-image/acquisition-cache";
import { acquireUploadedImage } from "@/attachments/use-daemon-uploaded-image";
import { buildDaemonUploadAttachmentId } from "@/attachments/utils";
import { ChatGalleryContext, type GalleryEntry } from "@/components/chat-gallery-context";
import { ChatImageLightbox, type ChatImageTarget } from "@/components/chat-image-lightbox";
import { markdownGalleryLoader } from "@/components/markdown/images";
import { prepareMarkdownSource } from "@/components/markdown/source";
import { isWeb } from "@/constants/platform";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { StreamItem } from "@/types/stream";

interface GalleryInput {
  items: readonly StreamItem[];
  agentId: string;
  serverId: string;
  workspaceRoot: string;
  client: DaemonClient | null;
}

// Collect only on open, before virtualization and turn folding hide older messages.
// Keep the order stable while new messages arrive. File reads wait for navigation.
export function collectChatImages({
  items,
  agentId,
  serverId,
  workspaceRoot,
  client,
}: GalleryInput) {
  const entries: GalleryEntry[] = [];
  for (const item of items) {
    if (item.kind === "user_message") {
      for (const image of item.images ?? []) {
        if (image.storageType !== "daemon-upload") {
          entries.push({
            occurrence: item.id,
            sourceId: image.id,
            load: async () => ({ type: "attachment", metadata: image }),
          });
          continue;
        }
        entries.push({
          occurrence: item.id,
          sourceId: buildDaemonUploadAttachmentId(serverId, image.id),
          load: async () => {
            const handle = client && acquireUploadedImage({ image, client, serverId });
            if (!handle) throw new Error("Image unavailable");
            try {
              return { type: "attachment", metadata: await handle.promise };
            } finally {
              handle.release();
            }
          },
        });
      }
    } else if (item.kind === "assistant_message" && item.text.includes("![")) {
      const occurrence = createAssistantImageOccurrenceKey({ agentId, itemId: item.id });
      const { images } = prepareMarkdownSource(item.text, workspaceRoot, { supportsSvg: true });
      for (const sourceId of new Set(images.map((image) => image.source))) {
        const load = markdownGalleryLoader(
          sourceId,
          { client, serverId, workspaceRoot, itemTimestampMs: item.timestamp.getTime() },
          occurrence,
        );
        if (load)
          entries.push({
            occurrence,
            sourceId,
            load: async () => ({ type: "attachment", metadata: await load() }),
          });
        else if (/^(https?:|data:|blob:)/i.test(sourceId))
          entries.push({
            occurrence,
            sourceId,
            load: async () => ({ type: "uri", uri: sourceId }),
          });
      }
    }
  }
  return entries;
}

export function ChatGalleryProvider({
  children,
  ...input
}: GalleryInput & { children: ReactNode }) {
  const [target, setTarget] = useState<ChatImageTarget | null>(null);
  const close = useCallback(() => setTarget(null), []);
  const open = useStableEvent((image: ChatImageTarget, occurrence: string, sourceId: string) => {
    if (!image.draftKey) return false;
    const entries = collectChatImages(input);
    const start = entries.findIndex(
      (entry) => entry.occurrence === occurrence && entry.sourceId === sourceId,
    );
    if (start < 0) return false;
    setTarget({ ...image, gallery: { entries, start } });
    return true;
  });
  return (
    <ChatGalleryContext.Provider value={isWeb ? open : null}>
      {children}
      {target && <ChatImageLightbox target={target} onClose={close} />}
    </ChatGalleryContext.Provider>
  );
}
