import { describe, expect, it } from "vitest";
import {
  InternalNavigationInbox,
  parseDesktopDeepLink,
  parseInternalLinkFromArgv,
} from "./agent-navigation.js";

describe("desktop internal navigation", () => {
  it("keeps repeated draft links independent and queues them until the renderer is ready", () => {
    const query = new URLSearchParams({ path: "/apphub", prompt: "hm-dev fxsj " });
    const first = parseDesktopDeepLink(`paseo-review://new?${query}`);
    const second = parseInternalLinkFromArgv(["Paseo Review", `paseo-review://new?${query}`]);
    expect(first).toMatchObject({ path: "/apphub", prompt: "hm-dev fxsj " });
    expect(second).toMatchObject({ path: "/apphub", prompt: "hm-dev fxsj " });
    expect(first).not.toEqual(second);
    const inbox = new InternalNavigationInbox();
    if (!first) throw new Error("Expected draft target");
    expect(inbox.deliverOrQueue(7, first)).toBeNull();
    expect(inbox.windowReady(7)).toEqual(first);
  });

  it("finds navigable paseo:// links among Electron launch arguments", () => {
    expect(
      parseInternalLinkFromArgv([
        "/Applications/Paseo.app/Contents/MacOS/Paseo",
        "--no-sandbox",
        "paseo://h/server-1/agent/agent-2",
      ]),
    ).toEqual({ kind: "agent", serverId: "server-1", agentId: "agent-2" });

    expect(parseInternalLinkFromArgv(["paseo", "paseo://h/server-1/workspace/ws-3"])).toEqual({
      kind: "workspace",
      serverId: "server-1",
      workspaceId: "ws-3",
    });

    expect(parseInternalLinkFromArgv(["paseo", "paseo://settings/general"])).toEqual({
      kind: "route",
      route: "/settings/general",
    });

    expect(parseInternalLinkFromArgv(["paseo", "paseo://pair#offer=secret"])).toBeNull();
  });

  it("holds navigation until the existing renderer is ready", () => {
    const inbox = new InternalNavigationInbox();
    const target = { kind: "agent" as const, serverId: "server-1", agentId: "agent-2" };

    expect(inbox.deliverOrQueue(7, target)).toBeNull();
    expect(inbox.windowReady(7)).toEqual(target);
    expect(inbox.deliverOrQueue(7, target)).toEqual(target);
  });

  it("returns only the newest navigation queued during startup", () => {
    const inbox = new InternalNavigationInbox();

    inbox.deliverOrQueue(7, { kind: "agent", serverId: "server-1", agentId: "agent-1" });
    inbox.deliverOrQueue(7, { kind: "route", route: "/sessions" });

    expect(inbox.windowReady(7)).toEqual({ kind: "route", route: "/sessions" });
    expect(inbox.windowReady(7)).toBeNull();
  });
});
