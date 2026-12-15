import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFetchQuery } from "@/data/query";
import {
  prepareChatImage,
  attachChatImage,
  findChatImage,
  type ChatImageSnapshot,
} from "@/attachments/chat-image.web";
import type { ImageReviewBinding, ImageReviewComment } from "@/attachments/image-review";
import { useDraftStore } from "@/stores/draft-store";
import {
  AttachmentLightbox,
  type ImageLightboxSource,
  type ReviewNavigation,
} from "./attachment-lightbox";
import type { ChatImageLightboxProps, ChatImageTarget } from "./chat-image-lightbox";

export function ChatImageLightbox({ target, onClose }: ChatImageLightboxProps) {
  if (!target?.draftKey)
    return <AttachmentLightbox source={target?.source ?? null} onClose={onClose} />;
  const key = JSON.stringify([
    target.draftKey,
    target.source.type === "attachment" ? target.source.metadata.id : target.source.uri,
  ]);
  return (
    <ChatImageSession key={key} target={target} draftKey={target.draftKey} onClose={onClose} />
  );
}

interface ReviewPage {
  snapshot: ChatImageSnapshot;
  initial: ImageReviewComment[];
  comments: ImageReviewComment[];
}

interface SessionProps {
  target: ChatImageTarget;
  draftKey: string;
  onClose(): void;
}

function ChatImageSession({ target, draftKey, onClose }: SessionProps) {
  const { gallery } = target;
  const [index, setIndex] = useState(gallery?.start ?? 0);
  // Pin only edited pages. Their bytes must stay identical even if a workspace file is replaced.
  const [pending] = useState(() => new Map<number, ReviewPage>());
  const [layout] = useState<ReviewNavigation["layout"]>(() => ({}));
  const move = useCallback(
    (next: number) => {
      if (gallery?.entries[next]) setIndex(next);
    },
    [gallery],
  );
  const navigation = useMemo<ReviewNavigation>(
    () => ({
      index,
      layout,
      count: gallery?.entries.length ?? 1,
      otherEdits: pending.size > Number(pending.has(index)),
      move,
    }),
    [index, gallery, pending, move, layout],
  );
  useEffect(() => {
    if (!gallery) return;
    const timer = setTimeout(() => {
      for (const i of [index - 1, index + 1]) {
        if (i === gallery.start || pending.has(i)) continue;
        // Warm the existing attachment caches, without fetching external URLs.
        void gallery.entries[i]?.load().catch(() => undefined);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [gallery, index, pending]);
  return (
    <ChatImagePreparation
      key={index}
      target={target}
      draftKey={draftKey}
      onClose={onClose}
      navigation={navigation}
      pending={pending}
    />
  );
}

interface PageProps extends SessionProps {
  navigation: ReviewNavigation;
  pending: Map<number, ReviewPage>;
}

function ChatImagePreparation({ target, draftKey, onClose, navigation, pending }: PageProps) {
  const { t } = useTranslation();
  const occurrence = useId();
  const { index } = navigation;
  const direct = !target.gallery || index === target.gallery.start ? target.source : null;
  const query = useFetchQuery({
    queryKey: ["chatImageReview", occurrence, index],
    queryFn: async ({ signal }): Promise<ReviewPage> => {
      const retained = pending.get(index);
      if (retained) return retained;
      const source = direct ?? (await target.gallery?.entries[index]?.load());
      if (!source) throw new Error(t("message.imageAddInvalid"));
      signal.throwIfAborted();
      const snapshot = await prepareChatImage({
        draftKey,
        ...(source.type === "attachment" ? { metadata: source.metadata } : { uri: source.uri }),
        invalidMessage: t("message.imageAddInvalid"),
        signal,
      });
      const draft = await useDraftStore.getState().hydrateDraftInput({ draftKey });
      const image = await findChatImage({ draftKey, snapshot, draft });
      const initial = image?.comments ?? [];
      return { snapshot, initial, comments: initial };
    },
    immutableWhen: () => true,
    dataShape: "value",
    gcTime: 0,
  });
  const retry = useCallback(() => {
    void query.refetch();
  }, [query]);
  const notice = useMemo(
    () => ({
      message: query.error
        ? t("composer.imageReview.prepareFailed", { reason: query.error.message })
        : t("composer.imageReview.preparing"),
      onRetry: query.error ? retry : undefined,
    }),
    [query.error, retry, t],
  );
  if (!query.data)
    return (
      <AttachmentLightbox
        source={direct}
        onClose={onClose}
        navigation={navigation}
        notice={notice}
      />
    );
  return (
    <ChatImageReview
      draftKey={draftKey}
      prepared={query.data}
      onClose={onClose}
      navigation={navigation}
      pending={pending}
    />
  );
}

function ChatImageReview({
  draftKey,
  prepared,
  onClose,
  navigation,
  pending,
}: Omit<PageProps, "target"> & { prepared: ReviewPage }) {
  const [comments, setComments] = useState(prepared.comments);
  const [initial, setInitial] = useState(prepared.initial);
  const [uri, setUri] = useState<string | null>(null);
  const { index } = navigation;
  useEffect(() => {
    const value = URL.createObjectURL(prepared.snapshot.blob);
    setUri(value);
    return () => URL.revokeObjectURL(value);
  }, [prepared.snapshot.blob]);
  const change = useCallback(
    (updated: ImageReviewComment[]) => {
      setComments(updated);
      if (JSON.stringify(updated) === JSON.stringify(initial)) pending.delete(index);
      else pending.set(index, { snapshot: prepared.snapshot, initial, comments: updated });
    },
    [index, initial, pending, prepared.snapshot],
  );
  const save = useCallback(
    async (updated: ImageReviewComment[]) => {
      await attachChatImage({
        draftKey,
        snapshot: prepared.snapshot,
        comments: JSON.stringify(updated) === JSON.stringify(initial) ? undefined : updated,
      });
      pending.delete(index);
      setInitial(updated);
    },
    [draftKey, prepared.snapshot, pending, index, initial],
  );
  const binding = useMemo<ImageReviewBinding>(
    () => ({ comments, onChange: change, initialComments: initial, onSave: save }),
    [comments, change, initial, save],
  );
  const source = useMemo<ImageLightboxSource | null>(
    () => (uri ? { type: "uri", uri } : null),
    [uri],
  );
  return (
    <AttachmentLightbox
      source={source}
      onClose={onClose}
      review={binding}
      navigation={navigation}
    />
  );
}
