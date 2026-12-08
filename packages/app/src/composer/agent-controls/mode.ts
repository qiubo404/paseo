import type { DraftAgentControlsProps } from "@/composer/agent-controls";
import type { AgentMode } from "@getpaseo/protocol/agent-types";
import type { AgentProviderDefinition } from "@getpaseo/protocol/provider-manifest";
import { PLAN_MODE_FEATURE_ID, selectableComposerModes } from "@/agent-controls/policy";

export function resolveAgentModeShortcut(input: {
  provider: string;
  planMode: boolean | undefined;
  modeOptions: readonly AgentMode[];
  selectedMode: string | null | undefined;
}):
  | { type: "feature"; featureId: string; value: boolean }
  | { type: "mode"; modeId: string }
  | null {
  if (input.provider === "codex") {
    if (input.planMode === undefined) return null;
    return {
      type: "feature",
      featureId: PLAN_MODE_FEATURE_ID,
      value: !input.planMode,
    };
  }
  const modeOptions = selectableComposerModes(input.provider, input.modeOptions);
  if (input.provider === "claude" && !modeOptions.some((mode) => mode.id === input.selectedMode)) {
    return modeOptions[0] ? { type: "mode", modeId: modeOptions[0].id } : null;
  }
  const modeId = resolveNextAgentModeId({
    modeOptions,
    selectedMode: input.selectedMode,
  });
  return modeId ? { type: "mode", modeId } : null;
}

export function resolveNextAgentModeId({
  modeOptions,
  selectedMode,
}: {
  modeOptions: readonly AgentMode[];
  selectedMode: string | null | undefined;
}): string | null {
  return resolveNextChoiceId(modeOptions, selectedMode);
}

export function resolveNextChoiceId(
  options: readonly { id: string }[],
  selectedId: string | null | undefined,
): string | null {
  if (options.length < 2) return null;

  const selectedIndex = options.findIndex((option) => option.id === selectedId);
  const currentIndex = selectedIndex >= 0 ? selectedIndex : 0;
  return options[(currentIndex + 1) % options.length].id;
}

export function resolveAgentControlsMode(agentControls?: DraftAgentControlsProps) {
  return agentControls ? "draft" : "ready";
}

/** A mode that runs tools without asking reads in the warning colour, so it is never picked by accident. */
export function isUnattendedMode(
  mode: AgentMode,
  provider: string,
  providerDefinitions: readonly AgentProviderDefinition[],
): boolean {
  if (mode.isUnattended !== undefined) {
    return mode.isUnattended === true;
  }
  const definitionMode = providerDefinitions
    .find((entry) => entry.id === provider)
    ?.modes.find((entry) => entry.id === mode.id);
  if (definitionMode?.isUnattended !== undefined) {
    return definitionMode.isUnattended === true;
  }
  // COMPAT(modeIsUnattended): added in v0.19.3, remove after 2027-06-06 once daemon floor >= v0.19.3
  // sends `AgentMode.isUnattended` over the wire.
  const tier = definitionMode?.colorTier ?? mode.colorTier;
  return tier === "dangerous";
}
