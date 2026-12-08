import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, SheetHeaderSubtitle } from "@/components/adaptive-modal-sheet";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { HostStatusDot } from "@/components/host-status-dot";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useHostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import type { UsageHost } from "./model";
import { usageCopy } from "./copy";
import { useUsageDisplay } from "./display";
import { useUsageHostSelection } from "./hosts";
import { UsageOptions } from "./options";
import { useAllHostsUsage, useLiveUsageReports } from "./queries";
import { UsageRefreshButton } from "./refresh-button";
import { UsageBody, UsageMessage } from "./usage-section";
import type { UsageView } from "./types";

interface UsageModalProps {
  visible: boolean;
  onClose: () => void;
  onDismiss: () => void;
}

/**
 * Usage over the current screen: a dialog on wide layouts, a bottom sheet on compact ones. It
 * shows every configured host independently, with Refresh all and Settings in its title row.
 */
export function UsageModal(props: UsageModalProps) {
  const { t } = useTranslation();
  const { groups, refreshHost, refreshAll, isRefreshing, canRefresh } = useAllHostsUsage();
  const { serverId, connectedHosts, select } = useUsageHostSelection();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const openSources = useCallback(
    (id: string) => {
      select(id);
      setOptionsOpen(true);
    },
    [select],
  );
  const selected = groups.find((group) => group.host.serverId === serverId);
  const selection = useMemo(
    () => (serverId ? { serverId, hosts: connectedHosts, onSelect: select } : undefined),
    [serverId, connectedHosts, select],
  );
  const controls = useMemo(
    () => (
      <View style={styles.controls}>
        <UsageRefreshButton busy={isRefreshing} disabled={!canRefresh} onRefresh={refreshAll} />
        <UsageOptions
          open={optionsOpen}
          onOpenChange={setOptionsOpen}
          serverId={serverId}
          hostSelection={selection}
          reports={selected?.view.kind === "ready" ? selected.view.reports : []}
        />
      </View>
    ),
    [canRefresh, isRefreshing, refreshAll, serverId, selection, selected, optionsOpen],
  );
  if (groups.length === 0) {
    return (
      <UsageModalFrame {...props}>
        <UsageMessage text={t("providerUsage.noHosts")} />
      </UsageModalFrame>
    );
  }
  return (
    <UsageModalFrame
      {...props}
      actions={controls}
      subtitle={connectedHosts.length > 1 ? selected?.host.label : undefined}
    >
      <View style={styles.groups}>
        {groups.map(({ host, view, refreshError }) => (
          <HostUsageGroup
            key={host.serverId}
            host={host}
            view={view}
            refreshError={refreshError}
            onOpenSources={openSources}
            onRefreshHost={refreshHost}
          />
        ))}
      </View>
    </UsageModalFrame>
  );
}

function HostUsageGroup({
  host,
  view,
  refreshError,
  onOpenSources,
  onRefreshHost,
}: {
  host: UsageHost;
  view: UsageView;
  refreshError: string | null;
  onOpenSources: (serverId: string) => void;
  onRefreshHost: (serverId: string) => void;
}) {
  const { t } = useTranslation();
  const chooseSources = useCallback(
    () => onOpenSources(host.serverId),
    [host.serverId, onOpenSources],
  );
  useLiveUsageReports(host.serverId, view.kind === "ready");
  const status = useHostRuntimeConnectionStatus(host.serverId);
  const refresh = useCallback(() => onRefreshHost(host.serverId), [host.serverId, onRefreshHost]);
  const { display } = useUsageDisplay(view.kind === "ready" ? view.reports : []);
  return (
    <View style={styles.group} testID={`usage-host-${host.serverId}`}>
      <View style={styles.hostHeader}>
        <HostStatusDot serverId={host.serverId} />
        <Text style={styles.hostLabel}>{host.label}</Text>
        <Text style={styles.hostStatus}>{t(`common.connectionStatus.${status}`)}</Text>
      </View>
      {refreshError ? (
        <Alert size="sm" variant="error" title={usageCopy.refreshFailed} description={refreshError}>
          <Button variant="outline" size="sm" onPress={refresh}>
            {usageCopy.retry}
          </Button>
        </Alert>
      ) : null}
      <UsageBody
        serverId={host.serverId}
        view={view}
        display={display}
        onRefresh={refresh}
        onOpenSources={chooseSources}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  controls: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  groups: { gap: theme.spacing[6] },
  group: { gap: theme.spacing[3] },
  hostHeader: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  hostLabel: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  hostStatus: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));

function UsageModalFrame({
  visible,
  onClose,
  onDismiss,
  actions,
  subtitle,
  children,
}: UsageModalProps & { actions?: ReactNode; subtitle?: string; children: ReactNode }) {
  const { t } = useTranslation();
  const title = t(builtinSidebarNavLabelKey("usage"));
  const header = useMemo(
    () => ({
      title,
      titleTestID: "usage-modal-title",
      subtitle: subtitle ? (
        <SheetHeaderSubtitle text={subtitle} testID="usage-modal-host" />
      ) : undefined,
      actions,
    }),
    [actions, subtitle, title],
  );
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      desktopMaxWidth={640}
      contextBridge={null}
      testID="usage-modal"
    >
      <View testID="usage-modal-body">{children}</View>
    </AdaptiveModalSheet>
  );
}
