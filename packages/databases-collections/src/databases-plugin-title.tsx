import React from 'react';
import { WorkspaceTab } from '@mongodb-js/compass-components';
import {
  useConnectionInfo,
  useConnectionInfoForId,
} from '@mongodb-js/compass-connections/provider';
import type { PluginHeaderProps } from '@mongodb-js/workspace-info';

import { DatabasesWorkspaceName } from './databases-plugin';

type PluginTitleProps = PluginHeaderProps<typeof DatabasesWorkspaceName>;

export function DatabasesPluginTitleComponent(props: PluginTitleProps) {
  const { id: connectionId } = useConnectionInfo();

  const connectionName = useConnectionInfoForId(connectionId)?.title || '';
  return (
    <WorkspaceTab
      {...props}
      connectionName={connectionName}
      type={DatabasesWorkspaceName}
      title={connectionName}
      tooltip={[['Connection', connectionName || '']]}
      iconGlyph="Server"
    />
  );
}
