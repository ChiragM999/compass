import React from 'react';
import {
  useConnectionInfo,
  useConnectionInfoForId,
} from '@mongodb-js/compass-connections/provider';
import { WorkspaceTab } from '@mongodb-js/compass-components';
import type { PluginHeaderProps } from '@mongodb-js/workspace-info';

export const WorkspaceName = 'Performance' as const;

type PluginTitleComponentProps = PluginHeaderProps<typeof WorkspaceName>;

export function ServerStatsPluginTitleComponent(
  props: PluginTitleComponentProps
) {
  const { id: connectionId } = useConnectionInfo();
  const connectionName = useConnectionInfoForId(connectionId)?.title || '';

  return (
    <WorkspaceTab
      {...props}
      type={WorkspaceName}
      connectionName={connectionName}
      title={`Performance: ${connectionName}`}
      tooltip={[['Performance', connectionName || '']]}
      iconGlyph="Gauge"
    />
  );
}
