import {
  buildInternalLink,
  buildInternalLinkRoute,
  parseInternalLink,
  type PaseoInternalLinkTarget,
} from "./internal-link.js";

export interface AgentDeepLinkTarget {
  serverId: string;
  agentId: string;
}

/** Desktop-only draft intake; opening this target never submits a message. */
export interface DraftDeepLinkTarget {
  path: string;
  prompt: string;
  draftId: string;
}

export type DesktopDeepLinkTarget = PaseoInternalLinkTarget | DraftDeepLinkTarget;

export function parseDraftDeepLink(input: string): Omit<DraftDeepLinkTarget, "draftId"> | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const validScheme = url.protocol === "paseo:" || url.protocol === "paseo-review:";
  if (
    !validScheme ||
    url.hostname !== "new" ||
    url.pathname !== "" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  )
    return null;
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 2 || !keys.includes("path") || !keys.includes("prompt")) return null;
  const path = url.searchParams.get("path") ?? "";
  const prompt = url.searchParams.get("prompt") ?? "";
  const absolutePath = path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
  if (!absolutePath || path.includes("\0") || !prompt.trim()) return null;
  return { path, prompt };
}

export function buildDraftDeepLinkRoute(target: DraftDeepLinkTarget): string {
  const query = new URLSearchParams({
    dir: target.path,
    prompt: target.prompt,
    draftId: target.draftId,
    local: "1",
  });
  return `/new?${query.toString()}`;
}
export function buildAgentDeepLinkRoute(
  target: AgentDeepLinkTarget,
): `/h/${string}/agent/${string}` {
  return buildInternalLinkRoute({
    kind: "agent",
    serverId: target.serverId,
    agentId: target.agentId,
  }) as `/h/${string}/agent/${string}`;
}

export function buildAgentDeepLink(target: AgentDeepLinkTarget): string {
  return buildInternalLink({
    kind: "agent",
    serverId: target.serverId,
    agentId: target.agentId,
  });
}

export function parseAgentDeepLink(input: string): AgentDeepLinkTarget | null {
  const target = parseInternalLink(input);
  if (!target || target.kind !== "agent") {
    return null;
  }
  return { serverId: target.serverId, agentId: target.agentId };
}
