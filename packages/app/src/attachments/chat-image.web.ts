import { getAttachmentStore } from "./store";
import { persistAttachmentFromBlob } from "./service";
import { retainAttachmentForGarbageCollection } from "./gc-retention";
import { getFileNameFromPath } from "./utils";
import type { DraftInput } from "@/stores/draft-store";
import type { AttachmentMetadata } from "./types";
import type { ImageReviewComment } from "./image-review";

export interface ChatImageSnapshot {
  contentKey: string;
  blob: Blob;
  fileName: string;
}

export async function loadChatImageBlob(
  uri: string,
  invalidMessage: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await fetch(uri, {
    signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  if (!blob.type.startsWith("image/") || blob.size === 0) throw new Error(invalidMessage);
  return blob;
}

/** Freeze the displayed bytes. Draft identity is scoped to a chat, separate from history storage. */
export async function prepareChatImage(input: {
  draftKey: string;
  uri?: string;
  metadata?: AttachmentMetadata;
  invalidMessage: string;
  signal?: AbortSignal;
}): Promise<ChatImageSnapshot> {
  const release = input.metadata ? retainAttachmentForGarbageCollection(input.metadata.id) : null;
  try {
    let uri = input.uri;
    if (input.metadata) {
      const encoded = await (
        await getAttachmentStore()
      ).encodeBase64({ attachment: input.metadata });
      uri = `data:${input.metadata.mimeType};base64,${encoded}`;
    }
    if (!uri) throw new Error(input.invalidMessage);
    const blob = await loadChatImageBlob(uri, input.invalidMessage, input.signal);
    return {
      contentKey: await imageContentKey(input.draftKey, blob),
      blob,
      fileName:
        input.metadata?.fileName ||
        (input.uri && /^https?:/i.test(input.uri)
          ? (getFileNameFromPath(new URL(input.uri).pathname) ?? "image")
          : "image"),
    };
  } finally {
    release?.();
  }
}

async function imageContentKey(draftKey: string, blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await new Blob([draftKey, "\0", blob]).arrayBuffer(),
  );
  return `chat-image-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export async function findChatImage(input: {
  draftKey: string;
  snapshot: ChatImageSnapshot;
  draft: DraftInput | undefined;
}) {
  for (const attachment of input.draft?.attachments ?? []) {
    if (attachment.kind !== "image") continue;
    try {
      const encoded = await (
        await getAttachmentStore()
      ).encodeBase64({ attachment: attachment.metadata });
      const blob = await loadChatImageBlob(
        `data:${attachment.metadata.mimeType};base64,${encoded}`,
        "Image unavailable",
      );
      if ((await imageContentKey(input.draftKey, blob)) === input.snapshot.contentKey)
        return attachment;
    } catch {
      // An unrelated missing attachment must not prevent adding a valid image.
    }
  }
  return undefined;
}

const saves = new Map<string, Promise<void>>();

interface AttachChatImageInput {
  draftKey: string;
  snapshot: ChatImageSnapshot;
  comments?: ImageReviewComment[];
}

async function commitChatImage(input: AttachChatImageInput): Promise<void> {
  const { useDraftStore } = await import("@/stores/draft-store");
  const draft = await useDraftStore.getState().hydrateDraftInput({ draftKey: input.draftKey });
  const existing = await findChatImage({ ...input, draft });
  if (existing && input.comments === undefined) return undefined;
  // Every commit owns fresh bytes; a historical message may still reference the previous image.
  const metadata = await persistAttachmentFromBlob({
    id: crypto.randomUUID(),
    blob: input.snapshot.blob,
    fileName: input.snapshot.fileName,
  });
  const release = retainAttachmentForGarbageCollection(metadata.id);
  try {
    await useDraftStore.getState().attachImage({
      draftKey: input.draftKey,
      metadata,
      comments: input.comments,
      replaceImageId: existing?.metadata.id,
    });
  } finally {
    release();
  }
  return undefined;
}

export async function attachChatImage(input: AttachChatImageInput): Promise<void> {
  const key = input.snapshot.contentKey;
  const pending = (saves.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => commitChatImage(input));
  saves.set(key, pending);
  try {
    await pending;
  } finally {
    if (saves.get(key) === pending) saves.delete(key);
  }
}
