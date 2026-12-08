import type { NotificationPermissionRequest } from "@getpaseo/protocol/agent-attention-notification";

export interface PermissionNotificationState {
  scope: string;
  focused: boolean;
  requests: readonly NotificationPermissionRequest[];
}

interface PermissionNotification {
  agentId: string;
  request: NotificationPermissionRequest;
  workspaceId: string | undefined;
}

interface PermissionNotificationPorts {
  getState: (agentId: string) => PermissionNotificationState | null;
  schedule: (callback: () => void, delayMs: number) => () => void;
  send: (notification: PermissionNotification) => Promise<boolean>;
  onError: (error: unknown) => void;
}

interface PendingNotification extends PermissionNotification {
  cancel: () => void;
}

interface AgentNotifications {
  scope: string;
  notified: Set<string>;
  sending: Set<string>;
  pending: Map<string, PendingNotification>;
}

function orderedInput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(orderedInput);
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
  const ordered = entries.map(([key, entry]) => [key, orderedInput(entry)]);
  return Object.fromEntries(ordered);
}

function permissionIdentity(request: NotificationPermissionRequest): string {
  const toolUseId = request.metadata?.toolUseId;
  const callId = typeof toolUseId === "string" ? toolUseId : request.id;
  return JSON.stringify([
    request.provider,
    request.kind,
    request.name,
    callId,
    orderedInput(request.input),
    request.metadata?.planText,
  ]);
}

export function createPermissionNotifications(ports: PermissionNotificationPorts) {
  const agents = new Map<string, AgentNotifications>();
  let connected = true;

  function cancelPending(agent: AgentNotifications): void {
    for (const pending of agent.pending.values()) pending.cancel();
    agent.pending.clear();
  }

  async function deliver(agent: AgentNotifications, key: string, pending: PendingNotification) {
    if (agents.get(pending.agentId) !== agent || agent.pending.get(key) !== pending) return;
    agent.pending.delete(key);
    const state = ports.getState(pending.agentId);
    const request = state?.requests.find((candidate) => candidate.id === pending.request.id);
    const eligible = connected && state?.scope === agent.scope && !state.focused && request;
    if (!eligible || permissionIdentity(request) !== key) return;

    agent.sending.add(key);
    try {
      const sent = await ports.send({
        agentId: pending.agentId,
        request,
        workspaceId: pending.workspaceId,
      });
      if (sent && agents.get(pending.agentId) === agent) agent.notified.add(key);
    } catch (error) {
      ports.onError(error);
    } finally {
      agent.sending.delete(key);
    }
  }

  function notify(agentId: string, workspaceId?: string): void {
    if (!connected) return;
    const state = ports.getState(agentId);
    if (!state || state.focused) return;
    const request = state.requests.at(-1);
    if (!request) return;

    let agent = agents.get(agentId);
    if (!agent || agent.scope !== state.scope) {
      if (agent) cancelPending(agent);
      agent = { scope: state.scope, notified: new Set(), sending: new Set(), pending: new Map() };
      agents.set(agentId, agent);
    }
    const key = permissionIdentity(request);
    if (agent.notified.has(key) || agent.sending.has(key)) return;
    const existing = agent.pending.get(key);
    if (existing?.request.id === request.id) return;
    existing?.cancel();

    // Providers can request permission while an automatic decision is still running.
    // Keep the approval UI immediate; only the OS interruption waits for that race.
    const current = agent;
    const pending: PendingNotification = {
      agentId,
      request,
      workspaceId,
      cancel: ports.schedule(() => void deliver(current, key, pending), 500),
    };
    agent.pending.set(key, pending);
  }

  function resolve(agentId: string, requestId: string): void {
    const agent = agents.get(agentId);
    if (!agent) return;
    for (const [key, pending] of agent.pending) {
      if (pending.request.id !== requestId) continue;
      pending.cancel();
      agent.pending.delete(key);
    }
  }

  function reconcile(): void {
    for (const [agentId, agent] of agents) {
      const state = ports.getState(agentId);
      if (!state || state.scope !== agent.scope) {
        cancelPending(agent);
        agents.delete(agentId);
        continue;
      }
      for (const pending of agent.pending.values()) {
        if (!state.requests.some((request) => request.id === pending.request.id)) {
          resolve(agentId, pending.request.id);
        }
      }
    }
  }

  function setConnected(value: boolean): void {
    connected = value;
    if (!connected) for (const agent of agents.values()) cancelPending(agent);
  }

  function dispose(): void {
    for (const agent of agents.values()) cancelPending(agent);
    agents.clear();
  }

  return { notify, resolve, reconcile, setConnected, dispose };
}
