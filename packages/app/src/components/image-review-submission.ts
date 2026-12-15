import { useCallback, useEffect, useRef } from "react";
import type { ImageReviewBinding, ImageReviewComment } from "@/attachments/image-review";

export type ImageReviewSaveState =
  | { kind: "editing" | "confirm" | "saving" }
  | { kind: "error"; message: string };

export function useImageReviewSubmission(input: {
  state: ImageReviewSaveState;
  setState(state: ImageReviewSaveState): void;
  binding?: ImageReviewBinding;
  sourceKey: string | null;
  comments: ImageReviewComment[];
  flush(): ImageReviewComment[];
  onClose(): void;
  otherEdits?: boolean;
}) {
  const { binding, comments, flush, onClose, state, setState, otherEdits } = input;
  const inFlight = useRef(false);
  useEffect(() => setState({ kind: "editing" }), [input.sourceKey, setState]);
  const dirty = JSON.stringify(comments) !== JSON.stringify(binding?.initialComments ?? []);
  const close = useCallback(() => {
    if (inFlight.current) return;
    const updated = flush();
    if (
      otherEdits ||
      (binding?.onSave && JSON.stringify(updated) !== JSON.stringify(binding.initialComments ?? []))
    )
      setState({ kind: "confirm" });
    else onClose();
  }, [binding, flush, onClose, setState, otherEdits]);
  const save = useCallback(() => {
    if (inFlight.current) return;
    const updated = flush();
    if (!binding?.onSave) {
      onClose();
      return;
    }
    inFlight.current = true;
    setState({ kind: "saving" });
    void binding
      .onSave(updated)
      .then(() => {
        if (otherEdits) setState({ kind: "editing" });
        else onClose();
        return undefined;
      })
      .catch((cause: unknown) =>
        setState({
          kind: "error",
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      )
      .finally(() => {
        inFlight.current = false;
      });
  }, [binding, flush, onClose, setState, otherEdits]);
  const keepEditing = useCallback(() => setState({ kind: "editing" }), [setState]);
  return { state, dirty, close, save, keepEditing };
}
