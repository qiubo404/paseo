import { useTranslation } from "react-i18next";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { supportsUsageReports } from "@getpaseo/client/internal/daemon-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UsageReportChangedStatusPayloadSchema } from "@getpaseo/protocol/messages";
import {
  skipToken,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useShallow } from "zustand/shallow";
import { useFetchQueries, useFetchQuery, useReplicaQueries } from "@/data/query";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import { getIsElectron } from "@/constants/platform";
import { readDesktopSystemIdleTimeMs } from "@/desktop/electron/idle";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useUsageInSidebar } from "./in-sidebar";
import {
  createUsageRefreshScheduler,
  resolveSidebarUsageTarget,
  usageRefreshTargetKey,
  type UsageRefreshTarget,
} from "./refresh-scheduler";
import { useHostFeature } from "@/runtime/host-features";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeConnectionStatuses,
  useHostsOnFirstConnection,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import { useUsageSetting } from "./setting";
import { usageCopy } from "./copy";
import {
  acknowledgeDeferredRefresh,
  applyPushedReport,
  markUsageRefreshFailure,
  nextUsagePollDelayMs,
  replaceReport,
  enabledHostUsageReports,
  resolveAgentUsageView,
  resolveUsageRefresh,
  resolveUsageView,
  settleReports,
  type UsageHost,
  type UsageQueryState,
  type AgentUsageView,
  type UsageRefresh,
  upsertReport,
} from "./model";
import type { UsageReportEntry, UsageView } from "./types";

// The daemon caches each report for five minutes, so re-reading it is cheap.
// An explicit refresh passes `forceRefresh` to bypass that cache.
const REPORTS_STALE_TIME_MS = 60_000;
const REPORTS_REFETCH_INTERVAL_MS = 5 * 60_000;
// A failed report is asked for again this often; the daemon backs its own retries off from 30s.
const FAILED_REPORTS_REFETCH_INTERVAL_MS = 60_000;

/** Every report list of a host: its own and each agent's. */
function hostUsageQueryKey(serverId: string) {
  return ["usage", serverId] as const;
}

/**
 * A host's own reports. The key differs only by host, so it is read with `dataShape: "value"`:
 * a list shape keeps the previous key's data while the next one loads, which would show one host's
 * reports as another's.
 */
function usageReportsQueryKey(serverId: string) {
  return [...hostUsageQueryKey(serverId), "reports"] as const;
}

function agentUsageQueryKey(serverId: string, agentId: string, usageScopeKey: string | undefined) {
  return [...hostUsageQueryKey(serverId), "agent", agentId, usageScopeKey ?? null] as const;
}

function useAgentUsageScopeKey(serverId: string, agentId: string | undefined) {
  return useSessionStore((state) =>
    agentId === undefined
      ? undefined
      : state.sessions[serverId]?.agents.get(agentId)?.usageScopeKey,
  );
}

function useClosedUsageAgent(serverId?: string, agentId?: string) {
  return useSessionStore((state) =>
    Boolean(
      serverId && agentId && state.sessions[serverId]?.agents.get(agentId)?.status === "closed",
    ),
  );
}

function requireClient(serverId: string) {
  const client = getHostRuntimeStore().getClient(serverId);
  if (!client) throw new Error(usageCopy.clientUnavailable);
  return client;
}

/**
 * Lists a host's reports, or one agent's, writing each into `queryKey` as it streams in so a slow
 * source never holds back the others. The finished list then replaces the streamed one, dropping
 * any report the host no longer has, but never a report refreshed while the list streamed.
 */
async function streamReports(input: {
  queryClient: QueryClient;
  queryKey: QueryKey;
  serverId: string;
  agentId?: string;
  forceRefresh?: boolean;
  /** Once aborted, reports still on their way are dropped instead of written. */
  signal?: AbortSignal;
}): Promise<UsageReportEntry[]> {
  const { queryClient, queryKey, serverId, agentId, forceRefresh = false, signal } = input;
  const { reports } = await requireClient(serverId).listUsageReports(
    { agentId, forceRefresh },
    (report) => {
      if (signal?.aborted) return;
      const entry = forceRefresh ? acknowledgeDeferredRefresh(report) : report;
      // A streamed report is not a loaded list: `dataUpdatedAt` stays where the last finished list
      // set it, 0 before the first, so the sidebar knows the first list is still loading.
      const { dataUpdatedAt = 0 } = queryClient.getQueryState(queryKey) ?? {};
      queryClient.setQueryData<UsageReportEntry[]>(
        queryKey,
        (current) => upsertReport(current, entry),
        { updatedAt: dataUpdatedAt },
      );
    },
  );
  const normalized = forceRefresh ? reports.map(acknowledgeDeferredRefresh) : reports;
  return settleReports(queryClient.getQueryData<UsageReportEntry[]>(queryKey), normalized);
}

async function listReports(
  queryClient: QueryClient,
  serverId: string,
  forceRefresh = false,
): Promise<UsageReportEntry[]> {
  const queryKey = usageReportsQueryKey(serverId);
  const attempted = queryClient.getQueryData<UsageReportEntry[]>(queryKey) ?? [];
  try {
    return await streamReports({ queryClient, queryKey, serverId, forceRefresh });
  } catch (error) {
    recordUsageRefreshFailure(queryClient, queryKey, attempted);
    throw error;
  }
}

function recordUsageRefreshFailure(
  queryClient: QueryClient,
  queryKey: QueryKey,
  attempted: readonly UsageReportEntry[],
): void {
  const { dataUpdatedAt } = queryClient.getQueryState(queryKey) ?? {};
  queryClient.setQueryData<UsageReportEntry[]>(
    queryKey,
    (current) => markUsageRefreshFailure(current, attempted),
    { updatedAt: dataUpdatedAt },
  );
}

async function getReport(
  serverId: string,
  reportId: string,
  forceRefresh = false,
  agentId?: string,
): Promise<UsageReportEntry | null> {
  return (
    (
      await requireClient(serverId).listUsageReports(
        agentId === undefined ? { reportIds: [reportId], forceRefresh } : { agentId, forceRefresh },
      )
    ).reports.find((report) => report.id === reportId) ?? null
  );
}

/**
 * Applies the reports a host updates on its own (from live Claude or Codex rate-limit telemetry)
 * to every usage list of that host showing the account, so they move without a poll.
 */
export function useLiveUsageReports(serverId: string | null, enabled: boolean): void {
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId ?? "");
  const connected = useHostRuntimeIsConnected(serverId ?? "");
  // COMPAT(usageReportUpdates): added in v0.18.2, remove gate after 2027-05-27.
  // Older hosts reject the event name, so subscribe only once the host advertises it.
  const supported = useHostFeature(serverId, "usageReportUpdates");
  useEffect(() => {
    if (!serverId || !client || !connected || !supported || !enabled) return;
    const feed = client.observeEvents(["status.usage_report_changed"]);
    feed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "status") return;
        const parsed = UsageReportChangedStatusPayloadSchema.safeParse(message.payload);
        if (!parsed.success) return;
        for (const query of queryClient
          .getQueryCache()
          .findAll({ queryKey: hostUsageQueryKey(serverId) })) {
          const current = query.state.data as UsageReportEntry[] | undefined;
          const next = applyPushedReport(current, parsed.data.report);
          if (!next || next === current) continue;
          // Preserve `dataUpdatedAt` so pushing one source never postpones the poll schedule
          // (or failed-report retry) of other sources in the same list.
          queryClient.setQueryData<UsageReportEntry[]>(query.queryKey, next, {
            updatedAt: query.state.dataUpdatedAt,
          });
        }
      },
    });
    return () => {
      void feed
        .release()
        .catch((error) => console.warn("[Usage] Failed to release the usage report feed", error));
    };
  }, [client, connected, enabled, queryClient, serverId, supported]);
}

function pollDelay(query: {
  state: { data: UsageReportEntry[] | undefined; dataUpdatedAt: number; errorUpdatedAt: number };
}): number {
  return nextUsagePollDelayMs({
    reports: query.state.data,
    updatedAt: Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt),
    now: Date.now(),
    intervalMs: REPORTS_REFETCH_INTERVAL_MS,
    errorIntervalMs: FAILED_REPORTS_REFETCH_INTERVAL_MS,
  });
}

function supportsUsage(session: SessionState | undefined): boolean {
  return supportsUsageReports(session?.serverInfo?.features);
}

async function refreshReports(queryClient: QueryClient, serverId: string): Promise<void> {
  await queryClient.fetchQuery({
    queryKey: usageReportsQueryKey(serverId),
    queryFn: () => listReports(queryClient, serverId, true),
    staleTime: 0,
  });
}

function toQueryState(query: {
  data: UsageReportEntry[] | undefined;
  error: unknown;
  isFetching: boolean;
}): UsageQueryState {
  return { data: query.data, error: query.error, isFetching: query.isFetching };
}

/** Usage reports for one host, as shown on its settings page. */
export function useHostUsage(serverId: string): { view: UsageView; refresh: () => void } {
  const setting = useUsageSetting(serverId);
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isSupported = useSessionStore((state) => supportsUsage(state.sessions[serverId]));
  const query = useFetchQuery({
    queryKey: usageReportsQueryKey(serverId),
    queryFn: () => listReports(queryClient, serverId),
    enabled: isConnected && isSupported && setting.enabled,
    dataShape: "value",
    staleTimeMs: REPORTS_STALE_TIME_MS,
  });
  useLiveUsageReports(serverId, isConnected && isSupported && setting.enabled);
  const mutation = useMutation({
    mutationKey: [...usageReportsQueryKey(serverId), "refresh"],
    mutationFn: (hostId: string) => refreshReports(queryClient, hostId),
  });
  const { mutate, variables } = mutation;
  const refresh = useCallback(() => mutate(serverId), [mutate, serverId]);
  const { t } = useTranslation();
  const hostLabel = useHosts().find((host) => host.serverId === serverId)?.label ?? serverId;
  const view = resolveUsageView(
    {
      hostLabel,
      enabled: setting.ready ? setting.enabled : undefined,
      isConnected,
      supportsUsage: isSupported,
      query: toQueryState(query),
      refreshState: variables === serverId ? resolveUsageRefresh(mutation) : "idle",
    },
    t,
  );
  return { view, refresh };
}

/** All configured hosts, with independent requests and the same cache as their cards/sidebar. */
export function useAllHostsUsage() {
  const queryClient = useQueryClient();
  const hosts = useUsageHosts();
  const settingHosts = useSessionStore(
    useShallow((state) =>
      hosts
        .filter((host) => state.sessions[host.serverId]?.serverInfo?.features?.usageSetting)
        .map((host) => host.serverId),
    ),
  );
  const configs = useReplicaQueries<MutableDaemonConfig>(
    hosts.map((host) => ({
      queryKey: daemonConfigQueryKey(host.serverId),
      queryFn: async () => (await requireClient(host.serverId).getDaemonConfig()).config,
      enabled: host.isConnected && host.supportsUsage,
      pushEvent: "status:daemon_config_changed",
    })),
  );
  const enabled = hosts.map((host, index) => {
    if (!settingHosts.includes(host.serverId)) return true;
    const config = configs[index]!.data;
    return config ? config.usage?.enabled !== false : undefined;
  });
  const queries = useFetchQueries<UsageReportEntry[]>(
    hosts.map((host, index) => ({
      queryKey: usageReportsQueryKey(host.serverId),
      queryFn: () => listReports(queryClient, host.serverId),
      enabled: host.isConnected && host.supportsUsage && enabled[index] === true,
      // A removed/reordered host must never inherit another host's placeholder reports.
      dataShape: "value",
      staleTimeMs: REPORTS_STALE_TIME_MS,
      retry: false,
    })),
  );
  const refreshHost = useCallback(
    (serverId: string) => {
      void refreshReports(queryClient, serverId).catch(() => undefined);
    },
    [queryClient],
  );
  const reportingHosts = hosts.filter(
    (host, index) => host.isConnected && host.supportsUsage && enabled[index] === true,
  );
  const mutation = useMutation({
    mutationFn: () =>
      Promise.allSettled(reportingHosts.map((host) => refreshReports(queryClient, host.serverId))),
  });
  const groups = hosts.map((host, index) => {
    const query = queries[index]!;
    const view = resolveUsageView({
      hostLabel: host.label,
      enabled: enabled[index],
      isConnected: host.isConnected,
      supportsUsage: host.supportsUsage,
      query: toQueryState(query),
    });
    const errorMessage = query.error instanceof Error ? query.error.message : String(query.error);
    return {
      host,
      view,
      // Keep previous/streamed cards, but never present a failed refresh as fresh data.
      refreshError: view.kind === "ready" && query.error ? errorMessage : null,
    };
  });
  const { mutate } = mutation;
  const refreshAll = useCallback(() => mutate(), [mutate]);
  return {
    groups,
    refreshHost,
    refreshAll,
    isRefreshing: mutation.isPending || queries.some((query) => query.isFetching),
    canRefresh: reportingHosts.length > 0,
  };
}

const NO_REPORTS: UsageReportEntry[] = [];

function sidebarUsageQueryKey(scope: UsageRefreshTarget) {
  return scope.agentId
    ? agentUsageQueryKey(scope.serverId, scope.agentId, scope.usageScopeKey)
    : usageReportsQueryKey(scope.serverId);
}

function useFocusedUsageTarget() {
  const workspace = useActiveWorkspaceSelection();
  const agentId = useSessionStore((state) => {
    if (!workspace) return null;
    const session = state.sessions[workspace.serverId];
    const focused = session?.focusedAgentId;
    return focused && session.agents.get(focused)?.workspaceId === workspace.workspaceId
      ? focused
      : null;
  });
  const serverId = workspace?.serverId;
  const terminalId = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.focusedTerminalId : null,
  );
  const hasWorkspace = Boolean(workspace);
  const usageScopeKey = useAgentUsageScopeKey(serverId ?? "", agentId ?? undefined);
  const focused = useMemo<UsageRefreshTarget | null>(() => {
    if (!serverId) return null;
    // Terminals have no agent-account identity; use their own host's reports.
    if (terminalId) return { serverId };
    if (agentId) return { serverId, agentId, usageScopeKey };
    return null;
  }, [serverId, agentId, terminalId, usageScopeKey]);
  return { focused, hasWorkspace };
}

function resolveSidebarUsageError(input: {
  queryError: unknown;
  canReport: boolean;
  hasTarget: boolean;
  hostLabel: string;
  hasConfig: boolean;
  configLoading: boolean;
}): string | null {
  if (input.queryError) {
    return input.queryError instanceof Error ? input.queryError.message : String(input.queryError);
  }
  if (!input.canReport && input.hasTarget) return usageCopy.hostUnavailable(input.hostLabel);
  if (!input.hasConfig && !input.configLoading && input.hasTarget) {
    return usageCopy.settingsUnavailable;
  }
  return null;
}

function resolveSidebarUsageSettled(input: {
  hasTarget: boolean;
  hasFallbackServer: boolean;
  settingReady: boolean;
  settingEnabled: boolean;
  canReport: boolean;
  hasFetched: boolean;
  configLoading: boolean;
}): boolean {
  if (!input.hasTarget) return !input.hasFallbackServer;
  if (!input.settingReady) return false;
  if (!input.settingEnabled || !input.canReport) return true;
  return input.hasFetched && !input.configLoading;
}

function useSidebarUsageTarget(fallbackServerId: string | null) {
  const { focused, hasWorkspace } = useFocusedUsageTarget();
  const [lastChat, setLastChat] = useState<UsageRefreshTarget | null>(null);
  useEffect(() => {
    if (focused?.agentId) setLastChat(focused);
  }, [focused]);
  const selected = focused ?? lastChat;
  const closed = useClosedUsageAgent(selected?.serverId, selected?.agentId);
  const target = useMemo(
    () => resolveSidebarUsageTarget(selected, closed, fallbackServerId),
    [selected, closed, fallbackServerId],
  );
  const refreshable = Boolean(focused || (!lastChat && !hasWorkspace));
  const connectionEpoch = useHostRuntimeSnapshot(target?.serverId ?? "")?.connectionEpoch ?? 0;
  return { focused, lastChat, target, refreshable, connectionEpoch };
}

/** Mounted once by the sidebar root; its consumers share both the query and the timer. */
export function useSidebarUsageQuery(fallbackServerId: string | null) {
  const queryClient = useQueryClient();
  const { focused, lastChat, target, refreshable, connectionEpoch } =
    useSidebarUsageTarget(fallbackServerId);
  const panelActive = useRetainedPanelActive();
  const active = useAppActivelyVisible() && panelActive;
  const { inSidebar } = useUsageInSidebar();
  const targetServerId = target?.serverId ?? null;
  const canReport = useHostReportsUsage(targetServerId ?? "");
  const setting = useUsageSetting(targetServerId);
  const { config, isLoading: configLoading } = useDaemonConfig(targetServerId);
  useLiveUsageReports(targetServerId, setting.enabled && active);
  const key = target ? usageRefreshTargetKey(target) : null;
  const query = useFetchQuery<UsageReportEntry[]>({
    queryKey: target ? sidebarUsageQueryKey(target) : ["usage", "sidebar", "none"],
    queryFn: skipToken,
    enabled: false,
    dataShape: "value",
    staleTimeMs: REPORTS_STALE_TIME_MS,
    gcTime: 0,
    retry: false,
  });
  const enabled = active && inSidebar && canReport && refreshable;
  const current = useRef({ key, enabled, connectionEpoch });
  current.current = { key, enabled, connectionEpoch };
  const requestedKey = useRef<string | null>(null);
  const scheduler = useMemo(
    () =>
      createUsageRefreshScheduler({
        now: Date.now,
        connectionEpoch: () => current.current.connectionEpoch,
        readIdleMs: () =>
          getIsElectron() ? readDesktopSystemIdleTimeMs(invokeDesktopCommand) : Promise.resolve(0),
        canRefresh: (scope) =>
          current.current.enabled && current.current.key === usageRefreshTargetKey(scope),
        updatedAt: (scope) =>
          queryClient.getQueryState(sidebarUsageQueryKey(scope))?.dataUpdatedAt ?? 0,
        fetch: (scope, forceRefresh) => {
          requestedKey.current = usageRefreshTargetKey(scope);
          return queryClient.fetchQuery({
            queryKey: sidebarUsageQueryKey(scope),
            queryFn: ({ signal }) =>
              streamReports({
                queryClient,
                queryKey: sidebarUsageQueryKey(scope),
                serverId: scope.serverId,
                agentId: scope.agentId,
                forceRefresh,
                signal,
              }),
            staleTime: 0,
            retry: false,
          });
        },
      }),
    [queryClient],
  );
  useEffect(() => {
    if (!target || !enabled) return;
    const check = () => {
      void scheduler
        .refresh(target, { verifyAccount: requestedKey.current !== key })
        .catch(() => undefined);
    };
    check();
    // Also checks for resumed desktop activity, using local idle time rather than vendor requests.
    if (!focused) return;
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, [target, key, enabled, focused, scheduler, connectionEpoch]);
  const refresh = useCallback(() => {
    if (target && focused) void scheduler.refresh(target, { force: true }).catch(() => undefined);
  }, [target, focused, scheduler]);
  const reports = useMemo(
    () =>
      setting.enabled && config
        ? enabledHostUsageReports(query.data ?? NO_REPORTS, config.providers)
        : NO_REPORTS,
    [config, query.data, setting.enabled],
  );
  const hostLabel = useHosts().find((host) => host.serverId === target?.serverId)?.label ?? "";
  const error = resolveSidebarUsageError({
    queryError: query.error,
    canReport,
    hasTarget: Boolean(target),
    hostLabel,
    hasConfig: Boolean(config),
    configLoading,
  });
  const settled = resolveSidebarUsageSettled({
    hasTarget: Boolean(target),
    hasFallbackServer: fallbackServerId !== null,
    settingReady: setting.ready,
    settingEnabled: setting.enabled,
    canReport,
    hasFetched: query.dataUpdatedAt > 0 || query.errorUpdatedAt > 0,
    configLoading,
  });
  return {
    reports,
    refresh,
    busy: query.isFetching,
    disabled: !focused || !canReport,
    hasTarget: setting.enabled && Boolean(focused || lastChat),
    loading: query.isFetching || configLoading,
    settled,
    label: hostLabel,
    error,
  };
}

interface UsageHostReportsInput {
  serverId: string | null;
  shouldPoll?: boolean;
}

/**
 * A host's reports, with periodic refresh enabled only by the visible sidebar summary. `settled`
 * turns true once a report list has finished loading or failed, or there is none to load.
 */
export function useUsageHostReports({ serverId, shouldPoll = false }: UsageHostReportsInput): {
  reports: UsageReportEntry[];
  settled: boolean;
} {
  const setting = useUsageSetting(serverId);
  const queryClient = useQueryClient();
  const { config, isLoading: configLoading } = useDaemonConfig(serverId);
  const query = useFetchQuery({
    enabled: setting.enabled,
    queryKey: usageReportsQueryKey(serverId ?? ""),
    queryFn: serverId ? () => listReports(queryClient, serverId) : skipToken,
    dataShape: "value",
    staleTimeMs: REPORTS_STALE_TIME_MS,
    // Respect `staleTimeMs` instead of `useFetchQuery`'s `"always"` default so hiding and
    // reopening the sidebar does not trigger an extra fetch or reset `dataUpdatedAt`.
    refetchOnMount: true,
    // Re-read after every update of the reports, so the next poll is due five minutes after the
    // last one landed, however often the summary was hidden in between.
    refetchInterval: shouldPoll ? pollDelay : false,
  });
  useLiveUsageReports(serverId, setting.enabled);
  const reports = useMemo(
    () =>
      setting.enabled && config
        ? enabledHostUsageReports(query.data ?? NO_REPORTS, config.providers)
        : NO_REPORTS,
    [config, query.data, setting.enabled],
  );
  if (serverId === null || !setting.ready) {
    return { reports: NO_REPORTS, settled: serverId === null };
  }
  if (!setting.enabled) return { reports: NO_REPORTS, settled: true };
  return {
    reports,
    settled: (query.dataUpdatedAt > 0 || query.errorUpdatedAt > 0) && !configLoading,
  };
}

/**
 * The reports of the account an agent runs under, as its meter's tooltip or sheet shows them.
 * Fetched while either is mounted, so only while it is open. Kept in the cache between opens, so
 * the first frame of a reopen shows them while its own request refreshes them.
 */
export function useAgentUsage(serverId: string, agentId: string): AgentUsageView {
  const queryClient = useQueryClient();
  const closed = useClosedUsageAgent(serverId, agentId);
  const canReport = useHostReportsUsage(serverId) && !closed;
  const usageScopeKey = useAgentUsageScopeKey(serverId, agentId);
  const queryKey = agentUsageQueryKey(serverId, agentId, usageScopeKey);
  const query = useFetchQuery({
    queryKey,
    // Consuming the signal cancels the request when the details close, so a report still on its
    // way cannot land under a scope the agent has since left.
    queryFn: ({ signal }) => streamReports({ queryClient, queryKey, serverId, agentId, signal }),
    enabled: canReport,
    // Another agent's reports never stand in while this one's load.
    dataShape: "value",
    // COMPAT(agentUsageScopeKey): added in v0.15.4, remove after 2027-05-09. Without the key,
    // an agent resumed under another login keeps its query, so its reports die with the details.
    gcTime: usageScopeKey === undefined ? 0 : Infinity,
    // The daemon's errors (an unknown agent) do not heal on retry, and reopening the details
    // fetches again; retrying would hold the loading sentence for seconds instead.
    retry: false,
    staleTimeMs: REPORTS_STALE_TIME_MS,
  });
  useLiveUsageReports(serverId, canReport);
  const { t } = useTranslation();
  return resolveAgentUsageView({ canReport, query: toQueryState(query) }, t);
}

/** Whether a host is connected and reports usage, read without fetching anything. */
export function useHostReportsUsage(serverId: string): boolean {
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isSupported = useSessionStore((state) => supportsUsage(state.sessions[serverId]));
  const setting = useUsageSetting(serverId);
  return isConnected && isSupported && setting.enabled;
}

/** Every host with whether it is connected and reports usage, in host order. */
export function useUsageHosts(): UsageHost[] {
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const connectionStatuses = useHostRuntimeConnectionStatuses(serverIds);
  const firstConnecting = useHostsOnFirstConnection(serverIds);
  const supportedServerIds = useSessionStore(
    useShallow((state) => serverIds.filter((serverId) => supportsUsage(state.sessions[serverId]))),
  );
  const informedServerIds = useSessionStore(
    useShallow((state) => serverIds.filter((serverId) => state.sessions[serverId]?.serverInfo)),
  );
  return useMemo(
    () =>
      hosts.map((host) => {
        const status = connectionStatuses.get(host.serverId);
        const isConnected = status === "online";
        return {
          serverId: host.serverId,
          label: host.label,
          isConnected,
          isConnecting:
            firstConnecting.has(host.serverId) ||
            (isConnected && !informedServerIds.includes(host.serverId)),
          supportsUsage: supportedServerIds.includes(host.serverId),
        };
      }),
    [connectionStatuses, firstConnecting, hosts, informedServerIds, supportedServerIds],
  );
}

/**
 * Refreshes a host report, or the agent's session reports. The result replaces the card
 * in the requesting view. Host and agent views can use different logins of the same account.
 */
export function useReportRefresh(
  serverId: string,
  entry: UsageReportEntry,
  agentId?: string,
): { refresh: () => void; refreshState: UsageRefresh } {
  const queryClient = useQueryClient();
  const usageScopeKey = useAgentUsageScopeKey(serverId, agentId);
  const queryKey =
    agentId === undefined
      ? usageReportsQueryKey(serverId)
      : agentUsageQueryKey(serverId, agentId, usageScopeKey);
  const mutation = useMutation({
    mutationKey: [...queryKey, "refresh", entry.id],
    mutationFn: (attempted: UsageReportEntry) => getReport(serverId, attempted.id, true, agentId),
    onSuccess: (report, attempted) => {
      const next = report ? acknowledgeDeferredRefresh(report) : null;
      queryClient.setQueryData<UsageReportEntry[]>(queryKey, (reports) =>
        reports ? replaceReport(reports, attempted.id, next) : reports,
      );
    },
    onError: (_error, attempted) => recordUsageRefreshFailure(queryClient, queryKey, [attempted]),
  });
  const { mutate } = mutation;
  const refresh = useCallback(() => mutate(entry), [mutate, entry]);
  return { refresh, refreshState: resolveUsageRefresh(mutation) };
}
