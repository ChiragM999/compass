import { registerCompassPlugin } from '@mongodb-js/compass-app-registry';
import { mongoDBInstancesManagerLocator } from '@mongodb-js/compass-app-stores/provider';
import {
  connectionInfoRefLocator,
  connectionsLocator,
} from '@mongodb-js/compass-connections/provider';
import { workspacesServiceLocator } from '@mongodb-js/compass-workspaces/provider';
import { QueryElsewhereModal } from './modal';
import { activatePlugin } from './store';

export const QueryElsewherePlugin = registerCompassPlugin(
  {
    name: 'QueryElsewhere',
    component: QueryElsewhereModal,
    activate: activatePlugin,
  },
  {
    connections: connectionsLocator,
    connectionInfoRef: connectionInfoRefLocator,
    instancesManager: mongoDBInstancesManagerLocator,
    workspaces: workspacesServiceLocator,
  }
);

export type { OpenQueryElsewhereEvent } from './store';
