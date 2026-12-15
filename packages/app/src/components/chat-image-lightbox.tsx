import type { ChatGallery } from "./chat-gallery-context";
import { AttachmentLightbox, type ImageLightboxSource } from "./attachment-lightbox";

export interface ChatImageTarget {
  source: ImageLightboxSource;
  draftKey?: string;
  gallery?: ChatGallery;
}
export interface ChatImageLightboxProps {
  target: ChatImageTarget | null;
  onClose(): void;
}

export function ChatImageLightbox({ target, onClose }: ChatImageLightboxProps) {
  return <AttachmentLightbox source={target?.source ?? null} onClose={onClose} />;
}
