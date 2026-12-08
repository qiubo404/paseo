import { randomUUID } from "node:crypto";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { getServerId } from "../support/helpers/server-id";
import { seedSidebarFooterPreferences } from "../support/helpers/sidebar-nav-settings";
import { installUsageReportsFixture } from "../support/helpers/usage-reports";
import {
  claudeAndCodexReports,
  openUsageFromItem,
  openUsageOptions,
  closeUsageOptions,
  closeUsage,
  expectUsageEntryRow,
  expectPinnedUsage,
} from "../support/helpers/usage-sidebar-item";

test("Check usage applies to the host and Turn on restores cards", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(180_000);
  const previous = (await e2eWorkerClient.getDaemonConfig()).config.usage ?? { enabled: true };
  try {
    const usage = await installUsageReportsFixture(page, {
      lists: [() => claudeAndCodexReports()],
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
    await gotoAppShell(page);
    await expectPinnedUsage(page, [/^31% /, /^54% /, /^7% /, /^12% /]);
    await openUsageFromItem(page);
    await usage.waitForListRequests(1);
    await openUsageOptions(page);
    await page.getByRole("switch", { name: "Check usage", exact: true }).click();
    await closeUsageOptions(page);
    await expect(page.getByRole("button", { name: "Turn on", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh all", exact: true })).toHaveCount(0);
    expect((await e2eWorkerClient.getDaemonConfig()).config.usage).toEqual({ enabled: false });
    // The item stays while it is on in the sidebar: a plain Usage row, with nothing to summarize.
    await expectUsageEntryRow(page);
    const before = usage.listRequests().length;
    await closeUsage(page);
    await page.reload();
    await openUsageFromItem(page);
    await expect(page.getByRole("button", { name: "Turn on", exact: true })).toBeVisible();
    expect(usage.listRequests()).toHaveLength(before);
    await page.getByRole("button", { name: "Turn on", exact: true }).click();
    await expect(page.getByText("Claude", { exact: true })).toBeVisible();
    expect((await e2eWorkerClient.getDaemonConfig()).config.usage).toEqual({ enabled: true });
    // A separate client changes the policy, as another device would.
    await e2eWorkerClient.patchDaemonConfig({ usage: { enabled: false } });
    await expect(page.getByRole("button", { name: "Turn on", exact: true })).toBeVisible();
    await e2eWorkerClient.patchDaemonConfig({ usage: { enabled: true } });
    await expect(page.getByText("Claude", { exact: true })).toBeVisible();
  } finally {
    await e2eWorkerClient.patchDaemonConfig({ usage: previous });
  }
});

test("all-host usage respects each host's switch during load, refresh and live changes", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(180_000);
  const previous = (await e2eWorkerClient.getDaemonConfig()).config.usage ?? { enabled: true };
  const secondary = await startIsolatedHostDaemon(
    `srv_usage_switch_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
  );
  try {
    await e2eWorkerClient.patchDaemonConfig({ usage: { enabled: false } });
    const primaryUsage = await installUsageReportsFixture(page, {
      lists: [() => claudeAndCodexReports()],
    });
    const secondaryUsage = await installUsageReportsFixture(page, {
      port: secondary.port,
      lists: [() => claudeAndCodexReports()],
    });
    await gotoAppShell(page);
    await addConnectedHostAndReload(page, {
      serverId: secondary.serverId,
      label: "Secondary box",
      port: secondary.port,
    });
    await openUsageFromItem(page);
    const primaryGroup = page.getByTestId(`usage-host-${getServerId()}`);
    const secondaryGroup = page.getByTestId(`usage-host-${secondary.serverId}`);
    await expect(primaryGroup.getByRole("button", { name: "Turn on", exact: true })).toBeVisible();
    await expect(secondaryGroup.getByText("Claude", { exact: true })).toBeVisible();
    expect(primaryUsage.listRequests()).toHaveLength(0);
    await page.getByRole("button", { name: "Refresh all", exact: true }).click();
    await expect
      .poll(() => secondaryUsage.listRequests().filter((request) => request.forceRefresh).length)
      .toBe(1);
    expect(primaryUsage.listRequests()).toHaveLength(0);

    await primaryGroup.getByRole("button", { name: "Turn on", exact: true }).click();
    await expect(primaryGroup.getByText("Claude", { exact: true })).toBeVisible();
    await e2eWorkerClient.patchDaemonConfig({ usage: { enabled: false } });
    await expect(primaryGroup.getByRole("button", { name: "Turn on", exact: true })).toBeVisible();
    await expect(primaryGroup.getByText("Claude", { exact: true })).toHaveCount(0);
    await expect(secondaryGroup.getByText("Claude", { exact: true })).toBeVisible();
  } finally {
    await e2eWorkerClient.patchDaemonConfig({ usage: previous });
    await secondary.close();
  }
});

test("older hosts keep usage without a Check usage switch", async ({ page }) => {
  test.setTimeout(180_000);
  await installUsageReportsFixture(page, {
    usageSettingSupported: false,
    lists: [() => claudeAndCodexReports()],
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await gotoAppShell(page);
  await openUsageFromItem(page);
  await expect(page.getByText("Claude", { exact: true })).toBeVisible();
  await openUsageOptions(page);
  await expect(page.getByRole("switch", { name: "Check usage", exact: true })).toHaveCount(0);
});
