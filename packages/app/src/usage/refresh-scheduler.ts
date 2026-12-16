export const USAGE_REFRESH_INTERVAL_MS = 5 * 60_000;
export const USAGE_IDLE_TIMEOUT_MS = 10 * 60_000;

export interface UsageRefreshTarget {
  serverId: string;
  agentId?: string;
  usageScopeKey?: string;
}

/** A closed chat has no live account. Keep the sidebar on that host without reusing its agent cache. */
export function resolveSidebarUsageTarget(
  selected: UsageRefreshTarget | null,
  closed: boolean,
  fallbackServerId: string | null,
): UsageRefreshTarget | null {
  if (selected) return closed ? { serverId: selected.serverId } : selected;
  return fallbackServerId ? { serverId: fallbackServerId } : null;
}

export function usageRefreshTargetKey(target: UsageRefreshTarget): string {
  return JSON.stringify([target.serverId, target.agentId ?? null, target.usageScopeKey ?? null]);
}

interface UsageRefreshSchedulerInput {
  now: () => number;
  connectionEpoch: () => number;
  readIdleMs: () => Promise<number | null>;
  canRefresh: (target: UsageRefreshTarget) => boolean;
  updatedAt: (target: UsageRefreshTarget) => number;
  fetch: (target: UsageRefreshTarget, force: boolean) => Promise<unknown>;
}

/** One owner for manual and automatic requests, including checks that finish after a tab switch. */
export function createUsageRefreshScheduler(input: UsageRefreshSchedulerInput) {
  const attempts = new Map<string, { epoch: number; at: number }>();
  const pending = new Map<string, { epoch: number; request: Promise<void> }>();

  function refresh(
    target: UsageRefreshTarget,
    options: { force?: boolean; verifyAccount?: boolean } = {},
  ): Promise<void> {
    const key = usageRefreshTargetKey(target);
    if (!input.canRefresh(target)) return Promise.resolve();
    const epoch = input.connectionEpoch();
    const existing = pending.get(key);
    if (existing) {
      if (existing.epoch === epoch) return existing.request;
      // The query cache would join the old request if we retried before it settled.
      const retry = () => refresh(target, options);
      return existing.request.then(retry, retry);
    }
    const attempt = attempts.get(key);
    const lastRead = Math.max(attempt?.at ?? 0, input.updatedAt(target));
    if (
      !options.force &&
      !options.verifyAccount &&
      (!attempt || attempt.epoch === epoch) &&
      input.now() - lastRead < USAGE_REFRESH_INTERVAL_MS
    )
      return Promise.resolve();

    async function run(): Promise<void> {
      if (!options.force) {
        const idleMs = await input.readIdleMs();
        if (idleMs !== null && idleMs >= USAGE_IDLE_TIMEOUT_MS) return undefined;
      }
      if (!input.canRefresh(target) || input.connectionEpoch() !== epoch) return undefined;
      try {
        await input.fetch(target, Boolean(options.force));
      } finally {
        // Back off failures on this connection only. A replacement daemon needs a fresh read.
        attempts.set(key, { epoch, at: input.now() });
      }
      return undefined;
    }
    const request = run();
    pending.set(key, { epoch, request });
    void request.finally(() => pending.delete(key)).catch(() => undefined);
    return request;
  }

  return { refresh };
}
