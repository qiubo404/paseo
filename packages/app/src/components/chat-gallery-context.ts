import { createContext, useContext } from "react";
import type { ChatImageTarget } from "./chat-image-lightbox";
import type { ImageLightboxSource } from "./attachment-lightbox";

export interface GalleryEntry {
  occurrence: string;
  sourceId: string;
  load: () => Promise<ImageLightboxSource>;
}

export interface ChatGallery {
  entries: GalleryEntry[];
  start: number;
}

export const ChatGalleryContext = createContext<
  ((target: ChatImageTarget, occurrence: string, sourceId: string) => boolean) | null
>(null);
export function useChatGallery() {
  return useContext(ChatGalleryContext);
}
