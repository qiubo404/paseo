import { describe, expect, it } from "vitest";
import type { NotificationPermissionRequest } from "@getpaseo/protocol/agent-attention-notification";
import {
  createPermissionNotifications,
  type PermissionNotificationState,
} from "./permission-notifications";

function permission(id: string, toolUseId = "tool-1"): NotificationPermissionRequest {
  return {
    id,
    provider: "claude",
    kind: "tool",
    name: "mcp__pgsql_prod__query",
    input: { sql: "SELECT 1" },
    metadata: { toolUseId },
  };
}

function setup() {
  let now = 0;
  const scheduled = new Map<() => void, number>();
  const sent: NotificationPermissionRequest[] = [];
  const errors: unknown[] = [];
  const delivery: { result: boolean; pending: Promise<boolean> | null } = {
    result: true,
    pending: null,
  };
  const states = new Map<string, PermissionNotificationState>();
  states.set("agent-1", { scope: "session-1:turn-1", focused: false, requests: [] });
  const notifications = createPermissionNotifications({
    getState: (agentId) => states.get(agentId) ?? null,
    schedule: (callback, delayMs) => {
      scheduled.set(callback, now + delayMs);
      return () => scheduled.delete(callback);
    },
    send: async ({ request }) => {
      sent.push(request);
      return delivery.pending ?? delivery.result;
    },
    onError: (error) => errors.push(error),
  });

  function pending(requests: NotificationPermissionRequest[], agentId = "agent-1") {
    const current = states.get(agentId);
    if (!current) throw new Error(`Missing test agent ${agentId}`);
    states.set(agentId, { ...current, requests });
  }

  async function advance(ms: number) {
    now += ms;
    for (const [callback, due] of scheduled) {
      if (due > now) continue;
      scheduled.delete(callback);
      callback();
    }
    await Promise.resolve();
  }

  return { notifications, sent, errors, states, pending, advance, delivery };
}

describe("permission notifications", () => {
  it("does not notify for an approval that resolves during the grace period", async () => {
    const test = setup();
    test.pending([permission("request-1")]);
    test.notifications.notify("agent-1");
    await test.advance(499);
    expect(test.sent).toEqual([]);

    test.pending([]);
    test.notifications.resolve("agent-1", "request-1");
    await test.advance(1);
    expect(test.sent).toEqual([]);
    expect(test.errors).toEqual([]);
  });

  it("notifies once after a real approval remains pending for 500ms", async () => {
    const test = setup();
    const request = permission("request-1");
    test.pending([request]);
    test.notifications.notify("agent-1");
    await test.advance(499);
    expect(test.sent).toEqual([]);
    await test.advance(1);
    expect(test.sent).toEqual([request]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([request]);
  });

  it("does not postpone a pending notification when the same event is delivered again", async () => {
    const test = setup();
    const request = permission("request-1");
    test.pending([request]);
    test.notifications.notify("agent-1");
    await test.advance(400);
    test.notifications.notify("agent-1");
    await test.advance(100);
    expect(test.sent).toEqual([request]);
  });

  it("does not notify again when one tool call is cancelled and reissued with new request IDs", async () => {
    const test = setup();
    const original = permission("request-1");
    test.pending([original]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    test.pending([]);
    test.notifications.resolve("agent-1", original.id);
    test.pending([permission("request-2")]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    test.pending([permission("request-3")]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([original]);
  });

  it("allows a cancelled transient approval to be reissued as a real pending approval", async () => {
    const test = setup();
    test.pending([permission("request-1")]);
    test.notifications.notify("agent-1");
    test.pending([]);
    test.notifications.resolve("agent-1", "request-1");
    const retry = permission("request-2");
    test.pending([retry]);
    test.notifications.notify("agent-1");
    test.notifications.resolve("agent-1", "request-1");
    await test.advance(500);
    expect(test.sent).toEqual([retry]);
  });

  it("notifies for a different tool call even when its SQL is identical", async () => {
    const test = setup();
    const first = permission("request-1");
    test.pending([first]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    const second = permission("request-2", "tool-2");
    test.pending([second]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([first, second]);
  });

  it("notifies again when a tool call requests approval for different input", async () => {
    const test = setup();
    const first = permission("request-1");
    test.pending([first]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    const second = { ...permission("request-2"), input: { sql: "SELECT 2" } };
    test.pending([second]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([first, second]);
  });

  it("deduplicates equivalent input with a different object key order", async () => {
    const test = setup();
    const first = {
      ...permission("request-1"),
      input: { sql: "SELECT 1", options: { a: 1, b: 2 } },
    };
    test.pending([first]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    test.pending([
      { ...permission("request-2"), input: { options: { b: 2, a: 1 }, sql: "SELECT 1" } },
    ]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([first]);
  });

  it("keeps independent requests without a provider tool identity distinct", async () => {
    const test = setup();
    const first = { ...permission("request-1"), metadata: undefined };
    const second = { ...permission("request-2"), metadata: undefined };
    test.pending([first]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    test.pending([second]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([first, second]);
  });

  it("does not retarget a stale attention event to a newer pending approval", async () => {
    const test = setup();
    test.pending([permission("request-1")]);
    test.notifications.notify("agent-1");
    test.pending([permission("request-2", "tool-2")]);
    await test.advance(500);
    expect(test.sent).toEqual([]);
  });

  it("discards an approval removed by a directory snapshot without a resolution event", async () => {
    const test = setup();
    test.pending([permission("request-1")]);
    test.notifications.notify("agent-1");
    test.pending([]);
    test.notifications.reconcile();
    await test.advance(500);
    expect(test.sent).toEqual([]);
  });

  it("suppresses the notification if the user focuses the agent during the grace period", async () => {
    const test = setup();
    const request = permission("request-1");
    test.pending([request]);
    test.notifications.notify("agent-1");
    test.states.set("agent-1", { scope: "session-1:turn-1", focused: true, requests: [request] });
    await test.advance(500);
    expect(test.sent).toEqual([]);
    test.states.set("agent-1", { scope: "session-1:turn-1", focused: false, requests: [request] });
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([request]);
  });

  it.each(["session-1:turn-2", "session-2:turn-1"])(
    "allows the same tool identity in a new scope %s",
    async (scope) => {
      const test = setup();
      const request = permission("request-1");
      test.pending([request]);
      test.notifications.notify("agent-1");
      await test.advance(500);
      test.states.set("agent-1", { scope, focused: false, requests: [request] });
      test.notifications.reconcile();
      test.notifications.notify("agent-1");
      await test.advance(500);
      expect(test.sent).toEqual([request, request]);
    },
  );

  it("keeps notification identities separate for different agents", async () => {
    const test = setup();
    const request = permission("request-1");
    test.pending([request]);
    test.states.set("agent-2", { scope: "session-1:turn-1", focused: false, requests: [request] });
    test.notifications.notify("agent-1");
    test.notifications.notify("agent-2");
    await test.advance(500);
    expect(test.sent).toEqual([request, request]);
  });

  it("cancels waiting notifications on disconnect and preserves prior deduplication on reconnect", async () => {
    const test = setup();
    const first = permission("request-1");
    test.pending([first]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    const second = permission("request-2", "tool-2");
    test.pending([second]);
    test.notifications.notify("agent-1");
    test.notifications.setConnected(false);
    await test.advance(500);
    expect(test.sent).toEqual([first]);
    test.notifications.setConnected(true);
    test.pending([permission("request-3")]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([first]);
  });

  it("does not mark a notification as delivered when the OS sender declines it", async () => {
    const test = setup();
    const request = permission("request-1");
    test.delivery.result = false;
    test.pending([request]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    test.delivery.result = true;
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([request, request]);
  });

  it("deduplicates retries while the OS sender is still accepting the first notification", async () => {
    const test = setup();
    let accept!: (sent: boolean) => void;
    test.delivery.pending = new Promise((resolve) => {
      accept = resolve;
    });
    const request = permission("request-1");
    test.pending([request]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    test.pending([permission("request-2")]);
    test.notifications.notify("agent-1");
    await test.advance(500);
    accept(true);
    await test.advance(0);
    test.notifications.notify("agent-1");
    await test.advance(500);
    expect(test.sent).toEqual([request]);
  });

  it("cancels pending notifications when the client is disposed", async () => {
    const test = setup();
    test.pending([permission("request-1")]);
    test.notifications.notify("agent-1");
    test.notifications.dispose();
    await test.advance(500);
    expect(test.sent).toEqual([]);
  });
});
