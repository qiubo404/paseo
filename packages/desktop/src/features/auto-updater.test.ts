import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UUID } from "builder-util-runtime";
import { describe, expect, it, vi } from "vitest";

const { autoUpdaterMock, getAllWindowsMock, desktopSettingsMock } = vi.hoisted(() => {
  const handlers = new Map<string, Set<(value: unknown) => void>>();
  return {
    getAllWindowsMock: vi.fn<() => unknown[]>(() => []),
    desktopSettingsMock: {
      mode: "automatic" as "automatic" | "notify" | "off",
      error: null as Error | null,
    },
    autoUpdaterMock: {
      handlers: {
        get: (event: string) => (value: unknown) => {
          for (const listener of handlers.get(event) ?? []) {
            listener(value);
          }
        },
      },
      logger: {
        debug: vi.fn(),
        error: vi.fn((message: unknown) => console.error(message)),
        info: vi.fn(),
        warn: vi.fn(),
      },
      checkForUpdates: vi.fn(),
      downloadUpdate: vi.fn(),
      setFeedURL: vi.fn(),
      on: vi.fn((event: string, handler: (value: unknown) => void) => {
        let set = handlers.get(event);
        if (!set) {
          set = new Set();
          handlers.set(event, set);
        }
        set.add(handler);
      }),
      removeListener: vi.fn((event: string, handler: (value: unknown) => void) => {
        handlers.get(event)?.delete(handler);
      }),
      quitAndInstall: vi.fn(),
    },
  };
});

vi.mock("electron", () => ({
  app: {
    // No userData path: update pacing has no state file here, so it paces nothing.
    getPath: vi.fn(),
    getVersion: vi.fn(() => "0.12.0"),
    isPackaged: true,
  },
  autoUpdater: undefined,
  BrowserWindow: {
    getAllWindows: getAllWindowsMock,
  },
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => {
      if (desktopSettingsMock.error) {
        throw desktopSettingsMock.error;
      }
      return {
        releaseChannel: "stable",
        updates: { mode: desktopSettingsMock.mode },
        notifications: { playSound: true },
        daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
      };
    },
  }),
}));

vi.mock("electron-updater", () => ({
  autoUpdater: autoUpdaterMock,
}));

import { app } from "electron";
import { createReviewUpdateChecker } from "./review-update-check";

import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  installAppUpdateOnQuit,
  createAppUpdateLifecycleLogger,
  resolveStagingUserId,
  runElectronQuitAndInstall,
  shouldInstallAppUpdateOnQuit,
  shouldUseWindowProgressBar,
} from "./auto-updater";

describe("checkForAppUpdate", () => {
  it("checks only release metadata for a review build without mistaking its base release for an update", async () => {
    vi.mocked(app.getVersion).mockReturnValueOnce("0.12.0-review.1");
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ tag_name: "v0.12.0", draft: false, prerelease: false })),
      );
    const calls = autoUpdaterMock.checkForUpdates.mock.calls.length;
    try {
      const result = await checkForAppUpdate({
        currentVersion: "0.12.0-review.1",
        releaseChannel: "stable",
        intent: "manual",
      });
      expect(result).toMatchObject({
        notificationOnly: true,
        hasUpdate: false,
        readyToInstall: false,
        latestVersion: "0.12.0",
      });
      expect(request).toHaveBeenCalledWith(
        "https://api.github.com/repos/getpaseo/paseo/releases/latest",
        expect.any(Object),
      );
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(calls);
    } finally {
      request.mockRestore();
    }
  });

  it("rejects review installs and quit-time installs before downloading or stopping any daemon", async () => {
    vi.mocked(app.getVersion).mockReturnValue("0.12.0-review.1");
    const beforeQuit = vi.fn();
    const downloads = autoUpdaterMock.downloadUpdate.mock.calls.length;
    const installs = autoUpdaterMock.quitAndInstall.mock.calls.length;
    try {
      expect(
        await downloadAndInstallUpdate(
          { currentVersion: "0.12.0-review.1", releaseChannel: "stable" },
          beforeQuit,
        ),
      ).toMatchObject({ installed: false });
      expect(
        await installAppUpdateOnQuit({
          currentVersion: "0.12.0-review.1",
          releaseChannel: "stable",
          signal: new AbortController().signal,
        }),
      ).toBe(false);
      expect(beforeQuit).not.toHaveBeenCalled();
      expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(downloads);
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(installs);
    } finally {
      vi.mocked(app.getVersion).mockReturnValue("0.12.0");
    }
  });
  it("treats an unpublished channel manifest as an unavailable update", async () => {
    const error = Object.assign(new Error("Cannot find latest-mac.yml"), {
      code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.logger.error(error);
      autoUpdaterMock.handlers.get("error")?.(error);
      throw error;
    });

    const result = await checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });

    expect(result).toEqual({
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "1.2.3",
      latestVersion: "1.2.3",
      body: null,
      date: null,
      errorMessage: null,
    });
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("treats ERR_UPDATER_NO_PUBLISHED_VERSIONS on Nightly as an unavailable update", async () => {
    const error = Object.assign(new Error("No published versions on GitHub"), {
      code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS",
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.logger.error(error);
      autoUpdaterMock.handlers.get("error")?.(error);
      throw error;
    });

    const result = await checkForAppUpdate({
      currentVersion: "0.21.7",
      releaseChannel: "nightly",
      intent: "manual",
    });

    expect(result).toEqual({
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "0.21.7",
      latestVersion: "0.21.7",
      body: null,
      date: null,
      errorMessage: null,
    });
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("keeps genuine updater failures visible", async () => {
    const error = new Error("network down");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.logger.error(error);
      autoUpdaterMock.handlers.get("error")?.(error);
      throw error;
    });

    const result = await checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });

    expect(result.errorMessage).toBe("network down");
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("configures electron-updater autoDownload from checkForAppUpdate options", async () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "1.2.5" },
    });

    const result = await checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "automatic",
      autoDownload: false,
    });

    expect((autoUpdaterMock as unknown as { autoDownload?: boolean }).autoDownload).toBe(false);
    expect(result).toMatchObject({
      hasUpdate: true,
      readyToInstall: false,
      downloading: false,
      latestVersion: "1.2.5",
    });
  });

  it("forwards download-progress to window progress bars on non-darwin platforms and avoids idle clears", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const setProgressBar = vi.fn();
    const send = vi.fn();
    try {
      getAllWindowsMock.mockReturnValue([
        { isDestroyed: () => false, setProgressBar, webContents: { send } },
      ]);
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.6" },
      });

      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
        autoDownload: true,
      });
      expect(setProgressBar).not.toHaveBeenCalled();

      autoUpdaterMock.handlers.get("download-progress")?.({
        percent: 42,
        transferred: 420,
        total: 1000,
        bytesPerSecond: 100,
      });

      expect(setProgressBar).toHaveBeenCalledWith(0.42);
      expect(send).toHaveBeenCalledWith("paseo:event:app-update-download-progress", {
        version: "1.2.6",
        percent: 42,
        transferred: 420,
        total: 1000,
        bytesPerSecond: 100,
      });

      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.2.6" });
      expect(setProgressBar).toHaveBeenLastCalledWith(-1);
      expect(setProgressBar).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith("paseo:event:app-update-download-progress", null);

      // A subsequent idle clear (e.g., switching channels) must not call setProgressBar(-1) again.
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: false,
        updateInfo: { version: "1.2.3" },
      });
      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "nightly",
        intent: "manual",
      });
      expect(setProgressBar).toHaveBeenCalledTimes(2);
    } finally {
      getAllWindowsMock.mockReturnValue([]);
      platformSpy.mockRestore();
    }
  });

  it("skips window progress bars on darwin while still forwarding renderer events", async () => {
    expect(shouldUseWindowProgressBar("darwin")).toBe(false);
    expect(shouldUseWindowProgressBar("win32")).toBe(true);
    expect(shouldUseWindowProgressBar("linux")).toBe(true);

    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const setProgressBar = vi.fn();
    const send = vi.fn();
    try {
      getAllWindowsMock.mockReturnValue([
        { isDestroyed: () => false, setProgressBar, webContents: { send } },
      ]);
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.11" },
      });

      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
        autoDownload: true,
      });
      autoUpdaterMock.handlers.get("download-progress")?.({
        percent: 55,
        transferred: 550,
        total: 1000,
        bytesPerSecond: 100,
      });
      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.2.11" });

      expect(setProgressBar).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledWith("paseo:event:app-update-download-progress", {
        version: "1.2.11",
        percent: 55,
        transferred: 550,
        total: 1000,
        bytesPerSecond: 100,
      });
      expect(send).toHaveBeenLastCalledWith("paseo:event:app-update-download-progress", null);
    } finally {
      getAllWindowsMock.mockReturnValue([]);
      platformSpy.mockRestore();
    }
  });

  it("gates automatic checks and autoDownload from desktop settings and falls back to automatic on read failure", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      autoUpdaterMock.checkForUpdates.mockClear();
      desktopSettingsMock.mode = "off";
      const offAuto = await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
      });
      expect(offAuto.hasUpdate).toBe(false);
      expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled();

      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.9" },
      });
      const offManual = await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "manual",
      });
      expect(offManual).toMatchObject({
        hasUpdate: true,
        downloading: false,
        latestVersion: "1.2.9",
      });

      desktopSettingsMock.mode = "automatic";
      desktopSettingsMock.error = new SyntaxError("Unexpected token } in JSON");
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.10" },
      });
      const fallbackResult = await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
      });
      expect(fallbackResult).toMatchObject({
        hasUpdate: true,
        downloading: true,
        latestVersion: "1.2.10",
      });
      expect(consoleWarn).toHaveBeenCalled();
      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.2.10" });
    } finally {
      desktopSettingsMock.mode = "automatic";
      desktopSettingsMock.error = null;
      consoleWarn.mockRestore();
    }
  });

  it("does not fail update events when setProgressBar throws", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const send = vi.fn();
    try {
      getAllWindowsMock.mockReturnValue([
        {
          isDestroyed: () => false,
          setProgressBar: () => {
            throw new Error("unsupported desktop environment");
          },
          webContents: { send },
        },
      ]);
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.7" },
      });

      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
        autoDownload: true,
      });
      expect(() => {
        autoUpdaterMock.handlers.get("download-progress")?.({
          percent: 50,
          transferred: 50,
          total: 100,
          bytesPerSecond: 10,
        });
      }).not.toThrow();
      expect(send).toHaveBeenCalledWith(
        "paseo:event:app-update-download-progress",
        expect.objectContaining({ version: "1.2.7", percent: 50 }),
      );
    } finally {
      getAllWindowsMock.mockReturnValue([]);
      platformSpy.mockRestore();
    }
  });

  it("reports a failure when quitAndInstall emits an installer error and returns normally", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "1.2.8" },
    });
    autoUpdaterMock.downloadUpdate.mockResolvedValueOnce(undefined);
    autoUpdaterMock.quitAndInstall.mockImplementationOnce(() => {
      autoUpdaterMock.handlers.get("error")?.(new Error("EROFS: read-only file system"));
    });

    const result = await downloadAndInstallUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
    });

    expect(result).toMatchObject({
      installed: false,
      errorMessage: "EROFS: read-only file system",
    });
    consoleError.mockRestore();
  });

  it("waits on macOS explicit installs until Squirrel reports an error or signals quit, while returning immediately on quit-time handoff", async () => {
    const updater = Object.assign(new EventEmitter(), {
      quitAndInstall: vi.fn(),
    });
    const nativeUpdater = new EventEmitter();

    const failedInstall = runElectronQuitAndInstall({
      platform: "darwin",
      updater,
      nativeUpdater,
      isSilent: false,
      isForceRunAfter: true,
    });
    expect(
      await Promise.race([failedInstall.then(() => "settled"), Promise.resolve("pending")]),
    ).toBe("pending");

    nativeUpdater.emit("error", new Error("Code signature invalid"));
    await expect(failedInstall).resolves.toEqual({
      started: false,
      errorMessage: "Code signature invalid",
    });
    expect(updater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);

    const restartInstall = runElectronQuitAndInstall({
      platform: "darwin",
      updater,
      nativeUpdater,
      isSilent: false,
      isForceRunAfter: true,
    });
    nativeUpdater.emit("before-quit-for-update");
    await expect(restartInstall).resolves.toEqual({ started: true });

    // Quit-time install (isForceRunAfter: false) returns immediately so
    // quit-lifecycle owns its separate handoff deadline.
    await expect(
      runElectronQuitAndInstall({
        platform: "darwin",
        updater,
        nativeUpdater,
        isSilent: true,
        isForceRunAfter: false,
      }),
    ).resolves.toEqual({ started: true });
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);

    // Explicit install times out cleanly instead of hanging forever if Squirrel never emits.
    await expect(
      runElectronQuitAndInstall({
        platform: "darwin",
        updater,
        nativeUpdater,
        isSilent: false,
        isForceRunAfter: true,
        timeoutMs: 10,
      }),
    ).resolves.toEqual({
      started: false,
      errorMessage: "Timed out waiting for the update installer to start.",
    });
    expect(updater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);
  });

  it("logs the update handoff with current and selected target versions", () => {
    const info = vi.fn();
    const lifecycleLog = createAppUpdateLifecycleLogger({ info });

    lifecycleLog.checkStarted({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });
    lifecycleLog.checkCompleted({
      currentVersion: "1.2.3",
      targetVersion: "1.2.5",
      releaseChannel: "stable",
      intent: "manual",
      hasUpdate: true,
      readyToInstall: true,
      errorMessage: null,
    });
    lifecycleLog.updateDownloaded("1.2.4");
    lifecycleLog.downloadRequested("1.2.5");
    lifecycleLog.quitAndInstallRequested({
      targetVersion: "1.2.5",
      isSilent: false,
      isForceRunAfter: true,
    });

    expect(info).toHaveBeenCalledWith("[auto-updater] check started", {
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });
    expect(info).toHaveBeenCalledWith("[auto-updater] update downloaded", {
      targetVersion: "1.2.4",
    });
    expect(info).toHaveBeenCalledWith("[auto-updater] download requested", {
      targetVersion: "1.2.5",
    });
    expect(info).toHaveBeenCalledWith("[auto-updater] quitAndInstall requested", {
      targetVersion: "1.2.5",
      isSilent: false,
      isForceRunAfter: true,
    });
  });
});

describe("shouldInstallAppUpdateOnQuit", () => {
  it("keeps Linux AppImage updates on the manual install path", () => {
    expect(shouldInstallAppUpdateOnQuit({ platform: "linux", isAppImage: true })).toBe(false);
    expect(shouldInstallAppUpdateOnQuit({ platform: "linux", isAppImage: false })).toBe(true);
    expect(shouldInstallAppUpdateOnQuit({ platform: "darwin", isAppImage: false })).toBe(true);
    expect(shouldInstallAppUpdateOnQuit({ platform: "win32", isAppImage: false })).toBe(true);
  });
});

describe("resolveStagingUserId", () => {
  it("creates and then reuses the on-disk staging user id", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "paseo-updater-id-"));
    const filePath = path.join(tempDir, ".updaterId");

    try {
      const first = await resolveStagingUserId(filePath);
      const stored = (await readFile(filePath, "utf8")).trim();
      const second = await resolveStagingUserId(filePath);

      expect(UUID.check(stored)).toBeTruthy();
      expect(second).toBe(first);
    } finally {
      await rm(tempDir, { force: true, recursive: true });
    }
  });
});

describe("review release notifications", () => {
  const release = (tag_name: string) => ({ tag_name, draft: false, prerelease: false });

  it("compares numeric release versions and never marks a release as installable", async () => {
    const read = vi.fn(async () => release("v0.12.10"));
    const check = createReviewUpdateChecker(read);
    expect(await check("0.12.2-review.1")).toMatchObject({
      notificationOnly: true,
      hasUpdate: true,
      readyToInstall: false,
      latestVersion: "0.12.10",
    });
    expect(await check("0.12.10-review.2")).toMatchObject({ hasUpdate: false });
    expect(await check("0.13.0-review.1")).toMatchObject({ hasUpdate: false });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("shares concurrent checks and checks again after thirty minutes", async () => {
    let time = 0;
    const read = vi.fn(async () => release("v0.13.0"));
    const check = createReviewUpdateChecker(read, () => time);
    await Promise.all([check("0.12.0-review.1"), check("0.12.0-review.1")]);
    expect(read).toHaveBeenCalledTimes(1);
    time = 30 * 60 * 1000;
    await check("0.12.0-review.1");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reports a network failure and retries without displaying a false update", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(release("v0.13.0"));
    const check = createReviewUpdateChecker(read);
    expect(await check("0.12.0-review.1")).toMatchObject({
      notificationOnly: true,
      hasUpdate: false,
      readyToInstall: false,
      errorMessage: "offline",
    });
    expect(await check("0.12.0-review.1")).toMatchObject({ hasUpdate: true, errorMessage: null });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not announce drafts or prereleases", async () => {
    for (const value of [
      { ...release("v0.13.0"), draft: true },
      { ...release("v0.13.0"), prerelease: true },
      release("v0.13.0-beta.1"),
    ]) {
      expect(await createReviewUpdateChecker(async () => value)("0.12.0-review.1")).toMatchObject({
        hasUpdate: false,
        readyToInstall: false,
        notificationOnly: true,
        errorMessage: expect.any(String),
      });
    }
  });

  it("falls back to the GitHub latest release redirect when the API is rate-limited", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("rate limit exceeded", {
          status: 403,
          headers: { "x-ratelimit-remaining": "0" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://github.com/getpaseo/paseo/releases/tag/v0.21.7" },
        }),
      );
    try {
      const check = createReviewUpdateChecker();
      const result = await check("0.21.6-review.1");
      expect(result).toMatchObject({
        notificationOnly: true,
        hasUpdate: true,
        readyToInstall: false,
        latestVersion: "0.21.7",
        body: null,
        date: null,
        errorMessage: null,
      });
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        "https://github.com/getpaseo/paseo/releases/latest",
        expect.objectContaining({ method: "HEAD", redirect: "manual" }),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects unexpected redirect targets and does not leak API response text on errors", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("secret body text", { status: 429 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/getpaseo/paseo/releases/tag/v9.9.9" },
        }),
      );
    try {
      const check = createReviewUpdateChecker();
      const result = await check("0.21.6-review.1");
      expect(result).toMatchObject({
        notificationOnly: true,
        hasUpdate: false,
        readyToInstall: false,
        errorMessage: "Release redirect did not point to a valid release tag",
      });
      expect(result.errorMessage).not.toContain("secret body text");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
