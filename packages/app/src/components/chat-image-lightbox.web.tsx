import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFetchQuery } from "@/data/query";
import { prepareChatImage, attachChatImage, findChatImage } from "@/attachments/chat-image.web";
import type { ImageReviewBinding, ImageReviewComment } from "@/attachments/image-review";
import { useDraftStore } from "@/stores/draft-store";
import { AttachmentLightbox, type ImageLightboxSource } from "./attachment-lightbox";
import type { ChatImageLightboxProps, ChatImageTarget } from "./chat-image-lightbox";

export function ChatImageLightbox({ target, onClose }: ChatImageLightboxProps) {
  if (!target?.draftKey)
    return <AttachmentLightbox source={target?.source ?? null} onClose={onClose} />;
  const key = JSON.stringify([
    target.draftKey,
    target.source.type === "attachment" ? target.source.metadata.id : target.source.uri,
  ]);
  return (
    <ChatImagePreparation key={key} target={target} draftKey={target.draftKey} onClose={onClose} />
  );
}

function ChatImagePreparation({
  target,
  draftKey,
  onClose,
}: {
  target: ChatImageTarget;
  draftKey: string;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const occurrence = useId();
  const query = useFetchQuery({
    queryKey: ["chatImageReview", occurrence],
    queryFn: async ({ signal }) => {
      const snapshot = await prepareChatImage({
        draftKey,
        ...(target.source.type === "attachment"
          ? { metadata: target.source.metadata }
          : { uri: target.source.uri }),
        invalidMessage: t("message.imageAddInvalid"),
        signal,
      });
      const draft = await useDraftStore.getState().hydrateDraftInput({ draftKey });
      const image = await findChatImage({ draftKey, snapshot, draft });
      return { snapshot, comments: image?.comments ?? [] };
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
    return <AttachmentLightbox source={target.source} onClose={onClose} notice={notice} />;
  return <ChatImageReview draftKey={draftKey} prepared={query.data} onClose={onClose} />;
}

function ChatImageReview({
  draftKey,
  prepared,
  onClose,
}: {
  draftKey: string;
  prepared: {
    snapshot: Awaited<ReturnType<typeof prepareChatImage>>;
    comments: ImageReviewComment[];
  };
  onClose(): void;
}) {
  const [comments, setComments] = useState(prepared.comments);
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    const value = URL.createObjectURL(prepared.snapshot.blob);
    setUri(value);
    return () => URL.revokeObjectURL(value);
  }, [prepared.snapshot.blob]);
  const save = useCallback(
    async (updated: ImageReviewComment[]) => {
      await attachChatImage({ draftKey, snapshot: prepared.snapshot, comments: updated });
    },
    [draftKey, prepared.snapshot],
  );
  const binding = useMemo<ImageReviewBinding>(
    () => ({ comments, onChange: setComments, initialComments: prepared.comments, onSave: save }),
    [comments, prepared.comments, save],
  );
  const source = useMemo<ImageLightboxSource | null>(
    () => (uri ? { type: "uri", uri } : null),
    [uri],
  );
  return <AttachmentLightbox source={source} onClose={onClose} review={binding} />;
}
