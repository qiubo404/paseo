import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import type { ImageReviewSaveState } from "./image-review-submission";

export function ImageReviewActions({
  explicitSave,
  state,
  dirty,
  onSave,
  onClose,
  onDiscard,
  onContinue,
}: {
  explicitSave: boolean;
  state: ImageReviewSaveState;
  dirty: boolean;
  onSave(): void;
  onClose(): void;
  onDiscard(): void;
  onContinue(): void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.container}>
      {state.kind === "confirm" ? (
        <Text style={styles.text}>{t("composer.imageReview.unsaved")}</Text>
      ) : null}
      <Button
        variant="default"
        size="sm"
        onPress={onSave}
        loading={state.kind === "saving"}
        disabled={explicitSave && !dirty}
        testID="image-review-done"
      >
        {t(explicitSave ? "composer.imageReview.saveToChat" : "composer.imageReview.done")}
      </Button>
      {explicitSave ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={state.kind === "saving"}
          onPress={state.kind === "confirm" ? onDiscard : onClose}
        >
          {t(state.kind === "confirm" ? "composer.imageReview.discard" : "common.actions.close")}
        </Button>
      ) : null}
      {state.kind === "confirm" ? (
        <Button variant="ghost" size="sm" onPress={onContinue}>
          {t("composer.imageReview.continueEditing")}
        </Button>
      ) : null}
      {state.kind === "error" ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {t("composer.imageReview.saveFailed", { reason: state.message })}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { gap: theme.spacing[2] },
  text: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
  error: { fontSize: theme.fontSize.sm, color: theme.colors.destructive },
}));
