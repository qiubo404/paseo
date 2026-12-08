import { randomUUID } from "node:crypto";
import {
  buildDraftDeepLinkRoute,
  parseDraftDeepLink,
  type DesktopDeepLinkTarget,
} from "@getpaseo/protocol/agent-deep-link";
import { buildInternalLinkRoute, parseInternalLink } from "@getpaseo/protocol/internal-link";

export function desktopDeepLinkRoute(target: DesktopDeepLinkTarget): string {
  return "draftId" in target ? buildDraftDeepLinkRoute(target) : buildInternalLinkRoute(target);
}

export function parseDesktopDeepLink(input: string): DesktopDeepLinkTarget | null {
  const draft = parseDraftDeepLink(input);
  if (draft) return { ...draft, draftId: randomUUID() };
  return parseInternalLink(input.replace(/^paseo-review:/i, "paseo:"));
}

export function parseInternalLinkFromArgv(argv: string[]): DesktopDeepLinkTarget | null {
  for (const arg of argv) {
    const target = parseDesktopDeepLink(arg);
    if (target) {
      return target;
    }
  }
  return null;
}

export class InternalNavigationInbox<TTarget = DesktopDeepLinkTarget> {
  private readonly readyWindows = new Set<number>();
  private readonly pendingByWindow = new Map<number, TTarget>();

  windowLoading(webContentsId: number): void {
    this.readyWindows.delete(webContentsId);
  }

  windowReady(webContentsId: number): TTarget | null {
    this.readyWindows.add(webContentsId);
    const pending = this.pendingByWindow.get(webContentsId) ?? null;
    this.pendingByWindow.delete(webContentsId);
    return pending;
  }

  deliverOrQueue(webContentsId: number, target: TTarget): TTarget | null {
    if (this.readyWindows.has(webContentsId)) {
      return target;
    }
    this.pendingByWindow.set(webContentsId, target);
    return null;
  }

  removeWindow(webContentsId: number): void {
    this.readyWindows.delete(webContentsId);
    this.pendingByWindow.delete(webContentsId);
  }
}
