import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { expect, onTestFinished, test, vi } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { WorkspaceAutoName } from "./workspace-auto-name.js";
import { createPersistedWorkspaceRecord, type WorkspaceRegistry } from "./workspace-registry.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import {
  writePaseoWorktreeFirstAgentBranchAutoNameMetadata,
  writePaseoWorktreeMetadata,
} from "../utils/worktree-metadata.js";

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

test("auto-name preserves workspace archival that lands during its metadata write", async () => {
  let workspace = createPersistedWorkspaceRecord({
    workspaceId: "workspace-auto-name",
    projectId: "project-auto-name",
    cwd: "/workspace",
    kind: "directory",
    displayName: "workspace",
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
  });
  const mutationStarted = deferred();
  const allowMutation = deferred();
  const updateEmitted = deferred();
  const workspaceRegistry = {
    update: async (_workspaceId, updater) => {
      mutationStarted.resolve();
      await allowMutation.promise;
      workspace = updater(workspace);
      return workspace;
    },
  } satisfies Pick<WorkspaceRegistry, "update">;
  const autoName = new WorkspaceAutoName({
    agentManager: {} as AgentManager,
    workspaceRegistry,
    workspaceGitService: {} as WorkspaceGitService,
    projectConfigStore: createTestProjectConfigStore(),
    providerSnapshotManager: {} as ProviderSnapshotManager,
    readDaemonConfig: () => ({}),
    gitMutation: { notifyGitMutation: async () => {} },
    emitWorkspaceUpdateForCwd: async () => {},
    emitWorkspaceUpdateForWorkspaceId: async () => updateEmitted.resolve(),
    logger: pino({ level: "silent" }),
    generateWorkspaceName: async () => ({ title: "generated", branch: null }),
  });

  autoName.scheduleForDirectory({
    workspaceId: workspace.workspaceId,
    cwd: workspace.cwd,
    firstAgentContext: { prompt: "Name this workspace" },
  });
  await mutationStarted.promise;
  const archivedAt = "2026-08-08T00:01:00.000Z";
  workspace = { ...workspace, updatedAt: archivedAt, archivedAt };
  allowMutation.resolve();
  await updateEmitted.promise;

  expect(workspace).toMatchObject({
    title: "generated",
    archivedAt,
  });
});

test("worktree auto-name with preserveTitle renames branch without overwriting workspace title", async () => {
  const repoDir = createTempDirSync("workspace-auto-name-preserve-");
  onTestFinished(() => removeTempDirSync(repoDir));
  execFileSync("git", ["init", repoDir], { stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "test@getpaseo.local"], {
    cwd: repoDir,
    stdio: "pipe",
  });
  execFileSync("git", ["config", "user.name", "Paseo Test"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: repoDir, stdio: "pipe" });
  writeFileSync(path.join(repoDir, "README.md"), "hello\n");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["branch", "-M", "placeholder-branch"], { cwd: repoDir, stdio: "pipe" });
  await writePaseoWorktreeMetadata(repoDir, { baseRefName: "main" });
  await writePaseoWorktreeFirstAgentBranchAutoNameMetadata(repoDir, {
    placeholderBranchName: "placeholder-branch",
  });

  let workspace = createPersistedWorkspaceRecord({
    workspaceId: "workspace-preserve-title",
    projectId: "project-preserve-title",
    cwd: repoDir,
    kind: "worktree",
    displayName: "Inspect daily metrics (12-13)",
    title: "Inspect daily metrics (12-13)",
    branch: "placeholder-branch",
    worktreeRoot: repoDir,
    isPaseoOwnedWorktree: true,
    createdAt: "2026-12-13T02:00:00.000Z",
    updatedAt: "2026-12-13T02:00:00.000Z",
  });
  const updateEmitted = deferred();
  const gitMutations: string[] = [];
  const autoName = new WorkspaceAutoName({
    agentManager: {} as AgentManager,
    workspaceRegistry: {
      update: async (_workspaceId, updater) => {
        workspace = updater(workspace);
        return workspace;
      },
    },
    workspaceGitService: {} as WorkspaceGitService,
    providerSnapshotManager: {} as ProviderSnapshotManager,
    readDaemonConfig: () => ({}),
    gitMutation: {
      notifyGitMutation: async (_cwd, reason) => {
        gitMutations.push(reason);
      },
    },
    emitWorkspaceUpdateForCwd: async () => updateEmitted.resolve(),
    emitWorkspaceUpdateForWorkspaceId: async () => {},
    logger: pino({ level: "silent" }),
    generateWorkspaceName: async () => ({
      title: "LLM overwritten title",
      branch: "inspect-daily-metrics",
    }),
  });

  // Intentionally pass the same prompt as the explicit title to verify preserveTitle blocks overwrite.
  autoName.scheduleForWorktree({
    workspace,
    firstAgentContext: { prompt: "Inspect daily metrics (12-13)" },
    preserveTitle: true,
  });
  await updateEmitted.promise;

  expect(workspace.title).toBe("Inspect daily metrics (12-13)");
  expect(workspace.branch).toBe("inspect-daily-metrics");
  expect(gitMutations).toEqual(["rename-branch"]);
});

test("worktree auto-name with preserveTitle skips redundant title generation when branch is not renamed", async () => {
  vi.useFakeTimers();
  try {
    const workspace = createPersistedWorkspaceRecord({
      workspaceId: "workspace-preserve-skip",
      projectId: "project-preserve-skip",
      cwd: "/tmp/non-git-workspace",
      kind: "worktree",
      displayName: "Scheduled title (12-13)",
      title: "Scheduled title (12-13)",
      branch: "existing-branch",
      worktreeRoot: "/tmp/non-git-workspace",
      isPaseoOwnedWorktree: true,
      createdAt: "2026-12-13T02:00:00.000Z",
      updatedAt: "2026-12-13T02:00:00.000Z",
    });
    let generateCalls = 0;
    let updateCalls = 0;
    const autoName = new WorkspaceAutoName({
      agentManager: {} as AgentManager,
      workspaceRegistry: {
        update: async (_workspaceId, updater) => {
          updateCalls += 1;
          return updater(workspace);
        },
      },
      workspaceGitService: {} as WorkspaceGitService,
      providerSnapshotManager: {} as ProviderSnapshotManager,
      readDaemonConfig: () => ({}),
      gitMutation: { notifyGitMutation: async () => {} },
      emitWorkspaceUpdateForCwd: async () => {},
      emitWorkspaceUpdateForWorkspaceId: async () => {},
      logger: pino({ level: "silent" }),
      generateWorkspaceName: async () => {
        generateCalls += 1;
        return { title: "Should not run", branch: "should-not-run" };
      },
    });

    autoName.scheduleForWorktree({
      workspace,
      firstAgentContext: { prompt: "Scheduled title (12-13)" },
      preserveTitle: true,
    });
    await vi.runAllTimersAsync();

    expect(generateCalls).toBe(0);
    expect(updateCalls).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
