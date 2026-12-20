import { useCallback, type ReactNode } from "react";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Check from "lucide-react-native/icons/check";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import MessageCirclePlus from "lucide-react-native/icons/message-circle-plus";
import X from "lucide-react-native/icons/x";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { ReviewNavigation } from "./attachment-lightbox";
import type { useImageReviewSubmission } from "./image-review-submission";

interface ReviewToolbarProps {
  navigation?: ReviewNavigation;
  explicitSave: boolean;
  go(index: number): void;
  submission: ReturnType<typeof useImageReviewSubmission>;
  onDiscard(): void;
  ready: boolean;
  compact: boolean;
}

function ReviewKey({
  label,
  testID,
  disabled,
  onPress,
  children,
  primary = false,
}: {
  label: string;
  testID: string;
  disabled: boolean;
  onPress(): void;
  children: ReactNode;
  primary?: boolean;
}) {
  const buttonStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.key,
      primary && styles.primary,
      hovered && !disabled && (primary ? styles.primaryHover : styles.hover),
      pressed && styles.pressed,
      disabled && styles.disabled,
    ],
    [primary, disabled],
  );
  return (
    <PressHighlight
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={buttonStyle}
    >
      {children}
    </PressHighlight>
  );
}

function PrimaryReviewIcon({ saving, explicitSave }: { saving: boolean; explicitSave: boolean }) {
  if (saving) return <LoadingSpinner color="white" size={24} />;
  if (explicitSave) return <MessageCirclePlus size={24} color="white" />;
  return <Check size={24} color="white" />;
}

function ReviewConfirmAlert({
  otherEdits,
  dirty,
  onSave,
  onContinue,
  onDiscard,
}: {
  otherEdits: boolean;
  dirty: boolean;
  onSave(): void;
  onContinue(): void;
  onDiscard(): void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.alert}>
      <Text style={styles.alertText}>
        {t(otherEdits ? "composer.imageReview.pendingImages" : "composer.imageReview.unsaved")}
      </Text>
      {dirty && (
        <Button size="sm" variant="default" onPress={onSave}>
          {t("composer.imageReview.saveToChat")}
        </Button>
      )}
      <Button size="sm" variant="outline" onPress={onContinue}>
        {t("composer.imageReview.continueEditing")}
      </Button>
      <Button size="sm" variant="ghost" onPress={onDiscard}>
        {t(otherEdits ? "composer.imageReview.discardAll" : "composer.imageReview.discard")}
      </Button>
    </View>
  );
}

export function ReviewToolbar({
  navigation,
  explicitSave,
  go,
  submission,
  onDiscard,
  ready,
  compact,
}: ReviewToolbarProps) {
  const { t } = useTranslation();
  const index = navigation?.index ?? 0;
  const count = navigation?.count ?? 1;
  const otherEdits = navigation?.otherEdits ?? false;
  const previous = useCallback(() => go(index - 1), [index, go]);
  const next = useCallback(() => go(index + 1), [index, go]);
  const { state, dirty } = submission;
  const saving = state.kind === "saving";
  const primaryDisabled = !ready || saving || (explicitSave && !navigation && !dirty);
  const primaryLabel = t(
    explicitSave ? "composer.imageReview.saveToChat" : "composer.imageReview.done",
  );
  const primaryText = t(explicitSave ? "common.actions.save" : "composer.imageReview.done");
  return (
    <View pointerEvents="box-none" style={compact ? styles.compactPosition : styles.position}>
      {state.kind === "confirm" ? (
        <ReviewConfirmAlert
          otherEdits={otherEdits}
          dirty={dirty}
          onSave={submission.save}
          onContinue={submission.keepEditing}
          onDiscard={onDiscard}
        />
      ) : (
        <View style={[styles.dock, compact && styles.horizontal]} testID="image-review-toolbar">
          <View style={styles.row}>
            <ReviewKey
              primary
              label={primaryLabel}
              testID="image-review-done"
              disabled={primaryDisabled}
              onPress={submission.save}
            >
              <PrimaryReviewIcon saving={saving} explicitSave={explicitSave} />
              <Text numberOfLines={1} style={styles.label}>
                {primaryText}
              </Text>
            </ReviewKey>
          </View>
          <View style={styles.row}>
            <ReviewKey
              label={t("common.actions.close")}
              testID="image-review-close"
              disabled={saving}
              onPress={submission.close}
            >
              <X color="white" size={24} />
              <Text numberOfLines={1} style={styles.label}>
                {t("common.actions.close")}
              </Text>
            </ReviewKey>
          </View>
          {count > 1 && (
            <View style={styles.row} testID="image-review-navigation">
              <ReviewKey
                label={t("composer.imageReview.previousImage")}
                testID="image-review-previous"
                disabled={index === 0 || saving}
                onPress={previous}
              >
                <ChevronLeft color="white" size={26} />
              </ReviewKey>
              <View style={styles.divider} />
              <ReviewKey
                label={t("composer.imageReview.nextImage")}
                testID="image-review-next"
                disabled={index === count - 1 || saving}
                onPress={next}
              >
                <ChevronRight color="white" size={26} />
              </ReviewKey>
            </View>
          )}
        </View>
      )}
      {state.kind === "error" && (
        <Text accessibilityRole="alert" style={styles.error}>
          {t("composer.imageReview.saveFailed", { reason: state.message })}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  position: {
    position: "absolute",
    right: 0,
    top: "50%",
    transform: [{ translateY: "-50%" }],
    alignItems: "flex-end",
  },
  compactPosition: {
    position: "absolute",
    top: -110,
    alignSelf: "center",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  dock: {
    padding: 8,
    gap: 10,
    borderRadius: 20,
    backgroundColor: "rgba(25,25,27,0.97)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  horizontal: { flexDirection: "row" },
  row: {
    width: 76,
    height: 76,
    flexDirection: "row",
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: "#373739",
  },
  key: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  primary: { backgroundColor: "#19734c" },
  primaryHover: { backgroundColor: "#21885c" },
  hover: { backgroundColor: "#505054" },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.32 },
  divider: { width: 1, backgroundColor: "rgba(255,255,255,0.33)" },
  label: { fontSize: 14, fontWeight: "600", color: "white" },
  alert: {
    padding: 12,
    width: 210,
    borderRadius: 14,
    gap: 8,
    backgroundColor: theme.colors.surface1,
  },
  alertText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  error: {
    marginTop: 8,
    width: 200,
    padding: 8,
    borderRadius: 8,
    color: theme.colors.destructive,
    backgroundColor: theme.colors.surface1,
  },
}));
