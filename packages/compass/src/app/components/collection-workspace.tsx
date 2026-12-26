import React from 'react';
import {
  WorkspaceTab as CollectionWorkspaceTab,
  CollectionTabsProvider,
} from '@mongodb-js/compass-collection';
import type { WorkspacePlugin } from '@mongodb-js/workspace-info';
import CompassQueryBarPlugin from '@mongodb-js/compass-query-bar';
import {
  CompassDocumentsPlugin,
  QueryElsewherePlugin,
} from '@mongodb-js/compass-crud';
import { CompassIndexesPlugin } from '@mongodb-js/compass-indexes';
import { CompassGlobalWritesPlugin } from '@mongodb-js/compass-global-writes';
import {
  CompassAggregationsPlugin,
  CompassSchemaPlugin,
  CompassSchemaValidationPlugin,
  ExplainPlanCollectionTabModal,
  ExportToLanguageCollectionTabModal,
} from './lazy-plugins';

const tabs = [
  CompassDocumentsPlugin,
  CompassAggregationsPlugin,
  CompassSchemaPlugin,
  CompassIndexesPlugin,
  CompassSchemaValidationPlugin,
  CompassGlobalWritesPlugin,
];

const modals = [
  ExplainPlanCollectionTabModal,
  ExportToLanguageCollectionTabModal,
  // Part of the documents package, which is loaded here already
  QueryElsewherePlugin,
];

/** The collection view with everything in it, loaded after the first screen */
export const CollectionWorkspace: WorkspacePlugin<'Collection'> = {
  ...CollectionWorkspaceTab,
  content: function CollectionWorkspaceContent(props) {
    return (
      <CollectionTabsProvider
        queryBar={CompassQueryBarPlugin}
        tabs={tabs}
        modals={modals}
      >
        <CollectionWorkspaceTab.content {...props} />
      </CollectionTabsProvider>
    );
  },
};
