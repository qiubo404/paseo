let activeTarget: ((prompt: string) => boolean) | undefined;

export function registerNewWorkspacePromptTarget(target: (prompt: string) => boolean) {
  activeTarget = target;
  return () => {
    if (activeTarget === target) activeTarget = undefined;
  };
}

export function insertNewWorkspacePrompt(prompt: string): boolean {
  return activeTarget?.(prompt) ?? false;
}
