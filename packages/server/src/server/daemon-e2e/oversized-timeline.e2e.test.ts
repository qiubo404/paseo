import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createDaemonTestContext } from "../test-utils/index.js";

test("a whole-turn page above 64 MiB can queue behind another reply without disconnecting", async () => {
  const ctx = await createDaemonTestContext();
  const cwd = mkdtempSync(path.join(tmpdir(), "queued-timeline-"));
  try {
    const agent = await ctx.client.createAgent({ provider: "codex", cwd });
    const output = "x".repeat(60 * 1024);
    for (let index = 0; index < 1200; index++) {
      await ctx.daemon.daemon.agentManager.appendTimelineItem(agent.id, {
        type: "tool_call",
        callId: `large-${index}`,
        name: "read_file",
        status: "completed",
        error: null,
        detail: { type: "unknown", input: {}, output },
      });
    }
    const pages = await Promise.all([
      ctx.client.fetchAgentTimeline(agent.id, { limit: 1 }),
      ctx.client.fetchAgentTimeline(agent.id, { limit: 40, wholeTurns: true }),
      ctx.client.fetchAgentTimeline(agent.id, { limit: 1 }),
    ]);
    expect(pages.map((page) => page.entries.length)).toEqual([1, 1200, 1]);
    expect(Buffer.byteLength(JSON.stringify(pages[1]))).toBeGreaterThan(64 * 1024 * 1024);
    const next = await ctx.client.fetchAgentTimeline(agent.id, { limit: 1 });
    expect(next.entries).toHaveLength(1);
  } finally {
    await ctx.cleanup();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 60_000);

// #2220: a timeline page is one WebSocket message, so a few huge entries used to close the socket.
test.each([40, 0])(
  "fetching image-heavy history with limit %i keeps the direct connection usable",
  async (limit) => {
    const ctx = await createDaemonTestContext();
    const cwd = mkdtempSync(path.join(tmpdir(), "oversized-timeline-"));
    try {
      const agent = await ctx.client.createAgent({ provider: "codex", cwd });
      const imageUrl = `data:image/jpeg;base64,${"A".repeat(14 * 1024 * 1024)}`;
      for (let index = 0; index < 5; index += 1) {
        await ctx.daemon.daemon.agentManager.appendTimelineItem(agent.id, {
          type: "tool_call",
          callId: `screenshot-${index}`,
          name: "node_repl.js",
          status: "completed",
          error: null,
          detail: {
            type: "unknown",
            input: { index },
            output: { _meta: { "codex/toolSurface": { screenshot: { url: imageUrl } } } },
          },
        });
      }

      const page = await ctx.client.fetchAgentTimeline(agent.id, { direction: "tail", limit });
      const screenshots = page.entries.filter((entry) => entry.item.type === "tool_call");
      expect(screenshots).toHaveLength(5);
      for (const entry of screenshots) {
        expect(Buffer.byteLength(JSON.stringify(entry.item))).toBeLessThanOrEqual(64 * 1024);
      }

      const next = await ctx.client.fetchAgentTimeline(agent.id, { direction: "tail", limit: 1 });
      expect(next.entries).toHaveLength(1);
    } finally {
      await ctx.cleanup();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
  60_000,
);
