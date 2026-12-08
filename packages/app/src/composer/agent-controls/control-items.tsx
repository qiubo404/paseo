import { useMemo } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { DensityIcon } from "@/components/ui/density-icon";
import type { AgentOptionControl, ProviderOptions } from "@getpaseo/protocol/agent-types";
import { SPEED_FEATURE_ID } from "@/agent-controls/policy";
import { getAgentFeatureIcon, ThinkingIcon } from "@/agent-controls/icons";
import {
  getControlTooltip,
  isControlActive,
  readSelectOption,
  readToggleOption,
  type ComposerOptionControls,
} from "@/agent-controls/option-controls";
import { ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import {
  type ComposerControlItem,
  type ComposerControlSurface,
} from "@/composer/agent-controls/composer-control";
import type { ComposerControlPresentation } from "@/composer/agent-controls/layout";
import { getAgentControlHintKey, getFeatureHighlightColor } from "@/composer/agent-controls/utils";

import { useActionHandler } from "@/actions";
import { useShortcutKeys } from "@/keyboard";
import { useComposerInput } from "@/composer/session";
import { useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { resolveNextChoiceId } from "./mode";

const SEARCH_THRESHOLD = 6;

function getFeatureHighlight(
  control: AgentOptionControl,
  options: ProviderOptions,
): ComposerControlItem["highlight"] {
  if (!isControlActive(control, options)) return undefined;
  const color = getFeatureHighlightColor(control.key);
  return color === "default" ? undefined : color;
}

function toFeatureItem(
  provider: string,
  control: AgentOptionControl,
  optionControls: ComposerOptionControls,
  surface: ComposerControlSurface,
  t: TFunction,
): ComposerControlItem | null {
  const { options, onSetOption } = optionControls;
  const base = {
    id: `feature-${control.key}`,
    title: control.label,
    icon: getAgentFeatureIcon(control.icon),
    highlight: getFeatureHighlight(control, options),
    testID: `agent-feature-${control.key}`,
  };
  if (control.type === "toggle") {
    const enabled = readToggleOption(control, options);
    const stateLabel = enabled ? t("agentControls.features.on") : t("agentControls.features.off");
    return {
      ...base,
      type: "toggle",
      tooltip:
        control.tooltip ??
        (surface === "toolbar" ? `${control.label}: ${stateLabel}` : control.label),
      value: enabled,
      onChange: (value) => onSetOption(control.key, value),
    };
  }
  if (provider === "codex" && control.key === SPEED_FEATURE_ID) {
    const current = readSelectOption(control, options);
    const normal = control.choices.find((choice) => choice.value === "default");
    const fast = control.choices.find(
      (choice) =>
        choice.label.toLowerCase() === "fast" || ["fast", "priority"].includes(choice.value),
    );
    if (!normal || (!fast && current === normal.value)) return null;
    const next = current === normal.value && fast ? fast : normal;
    const label = control.choices.find((choice) => choice.value === current)?.label ?? current;
    return {
      ...base,
      type: "action",
      title: `${control.label}: ${label}`,
      tooltip: `${control.label}: ${label} → ${next.label}`,
      highlight: fast && current === fast.value ? "yellow" : undefined,
      onPress: () => onSetOption(control.key, next.value),
    };
  }
  const iconOnly = control.desktopTrigger === "icon";
  return {
    ...base,
    type: "select",
    tooltip: getControlTooltip(control),
    value: readSelectOption(control, options),
    choices: control.choices,
    iconOnly,
    onChange: (value) => onSetOption(control.key, value),
  };
}

interface ThinkingControl {
  options: readonly { id: string; label: string }[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  /** The select's displayed label, falling back like the compact model sheet. */
  displayLabel: string;
}

export function useModelPickerShortcut(disabled: boolean) {
  const { isActiveComposer } = useComposerKeyboardScope();
  const input = useComposerInput();
  const action =
    isActiveComposer && !disabled && input
      ? {
          id: "paseo/message-input.model-toggle",
          canOpen: input.isFocused,
        }
      : undefined;
  const keys = useShortcutKeys(action ? "paseo/message-input.model-toggle" : null);
  return { action, keys };
}

export function useEffortCycleShortcut(thinking: ThinkingControl | null, disabled: boolean) {
  const { isActiveComposer } = useComposerKeyboardScope();
  const input = useComposerInput();
  const nextEffortId = resolveNextChoiceId(thinking?.options ?? [], thinking?.selectedId);
  const canCycleEffort = isActiveComposer && !disabled && nextEffortId !== null && input !== null;
  useActionHandler(
    "paseo/message-input.effort-cycle",
    () => {
      if (!thinking || nextEffortId === null) return { handled: false };
      thinking.onSelect(nextEffortId);
    },
    { enabled: () => canCycleEffort && (input?.isFocused() ?? false) },
  );
  return useShortcutKeys(canCycleEffort ? "paseo/message-input.effort-cycle" : null);
}

/** The thinking select and the option controls, as the data `ComposerControl` draws. */
export function useAgentControlItems({
  provider,
  surface,
  presentation,
  thinking,
  optionControls,
}: {
  provider: string;
  surface: ComposerControlSurface;
  presentation: ComposerControlPresentation;
  thinking: ThinkingControl | null;
  optionControls: ComposerOptionControls | undefined;
}): { thinking: ComposerControlItem[]; features: ComposerControlItem[] } {
  const { t } = useTranslation();

  const thinkingItem = useMemo(
    () => (thinking ? [toThinkingItem({ thinking, surface, presentation, t })] : []),
    [presentation, surface, t, thinking],
  );
  const features = useMemo(
    () =>
      optionControls
        ? optionControls.controls
            .map((control) => toFeatureItem(provider, control, optionControls, surface, t))
            .filter((item) => item !== null)
        : [],
    [provider, optionControls, surface, t],
  );
  return { thinking: thinkingItem, features };
}

function toThinkingItem({
  thinking,
  surface,
  presentation,
  t,
}: {
  thinking: ThinkingControl;
  surface: ComposerControlSurface;
  presentation: ComposerControlPresentation;
  t: TFunction;
}): ComposerControlItem {
  const isSheet = surface === "sheet";
  return {
    id: "thinking",
    type: "select",
    title: t("agentControls.thinking.title"),
    icon: ThinkingIcon,
    tooltip: t(getAgentControlHintKey("thinking")),
    accessibilityLabel: t("agentControls.thinking.selectWithValue", {
      value: thinking.displayLabel,
    }),
    testID: isSheet ? "agent-controls-thinking" : "agent-thinking-selector",
    value: thinking.options.some((option) => option.id === thinking.selectedId)
      ? (thinking.selectedId ?? null)
      : (thinking.options[0]?.id ?? null),
    choices: thinking.options.map((option) => ({ value: option.id, label: option.label })),
    onChange: thinking.onSelect,
    iconOnly: !presentation.showThinkingLabel,
    showCaret: presentation.showCarets,
    searchable: !isSheet && thinking.options.length > SEARCH_THRESHOLD,
    desktopMinWidth: 200,
    renderOption: (args) => <ThinkingOption {...args} />,
  };
}

function ThinkingOption({
  option,
  selected,
  active,
  onPress,
}: {
  option: ComboboxOption;
  selected: boolean;
  active: boolean;
  onPress: () => void;
}) {
  const leadingSlot = useMemo(
    () => <DensityIcon icon={ThinkingIcon} size="md" color="foreground" />,
    [],
  );
  return (
    <ComboboxItem
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}
