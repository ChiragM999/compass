import React, { type PropsWithChildren } from 'react';
import { render } from '@mongodb-js/testing-library-compass';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import { PreferencesProvider } from '@mongodb-js/compass-preferences-model/provider';
import QueryBarPlugin from '@mongodb-js/compass-query-bar';

export const MockQueryBarPlugin = QueryBarPlugin.withMockServices({
  dataService: {
    sample() {
      return Promise.resolve([]);
    },
    getConnectionString() {
      return { hosts: [] } as any;
    },
  } as any,
  instance: { on() {}, removeListener() {} } as any,
  atlasAiService: {} as any,
  collection: {
    fetchMetadata: () => Promise.resolve({} as any),
  } as any,
  fieldStore: { getSchemaFieldsForNamespace: () => undefined } as any,
});

export const renderWithQueryBar = (
  component: React.ReactElement,
  { preferences }: { preferences: PreferencesAccess }
) => {
  const queryBarProps = {
    namespace: 'compass-crud.test',
    isReadonly: false,
    isTimeSeries: false,
    isClustered: false,
    isFLE: false,
    isSearchIndexesSupported: false,
    isDataLake: false,
    isAtlas: false,
    serverVersion: '8.0.0',
  };

  return render(component, {
    wrapper: ({ children }: PropsWithChildren<unknown>) => (
      <PreferencesProvider value={preferences}>
        <MockQueryBarPlugin {...queryBarProps}>{children}</MockQueryBarPlugin>
      </PreferencesProvider>
    ),
  });
};
