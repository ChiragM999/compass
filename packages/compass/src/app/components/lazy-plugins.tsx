import { useConnectionsList } from '@mongodb-js/compass-connections/provider';
import React, {
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type {
  AnyWorkspace,
  WorkspacePlugin,
  WorkspacePluginProps,
  PluginHeaderProps,
} from '@mongodb-js/workspace-info';
import type { CollectionTabPluginMetadata } from '@mongodb-js/compass-collection';
import type AppRegistry from '@mongodb-js/compass-app-registry';
import {
  useGlobalAppRegistry,
  useLocalAppRegistry,
} from '@mongodb-js/compass-app-registry';

import { Banner, Button, FormModal } from '@mongodb-js/compass-components';

class FeatureLoadError extends Error {}

type LoadBoundaryProps = React.PropsWithChildren<{
  onRetry: () => void;
  onDismiss?: () => void;
}>;

class LoadBoundary extends React.Component<LoadBoundaryProps> {
  state = { failed: false };

  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof FeatureLoadError)) throw error;
    return { failed: true };
  }

  retry = () => {
    this.props.onRetry();
    this.setState({ failed: false });
  };

  render() {
    if (!this.state.failed) {
      return this.props.children;
    }
    if (this.props.onDismiss) {
      return (
        <FormModal
          open
          title="Could not open this feature"
          submitButtonText="Retry"
          onSubmit={this.retry}
          onCancel={this.props.onDismiss}
        >
          The feature could not be loaded. Try again.
        </FormModal>
      );
    }
    return (
      <Banner variant="danger">
        Could not load this feature. <Button onClick={this.retry}>Retry</Button>
      </Banner>
    );
  }
}

function deferredComponent<P extends object>(
  load: () => Promise<React.ComponentType<P>>
) {
  type FeatureProps = { featureProps: P };
  let current:
    | React.LazyExoticComponent<React.FunctionComponent<FeatureProps>>
    | undefined;
  const getComponent = () =>
    (current ??= lazy(async () => {
      try {
        const Loaded = await load();
        return {
          default: ({ featureProps }: FeatureProps) => (
            <Loaded {...featureProps} />
          ),
        };
      } catch (cause) {
        current = undefined;
        throw new FeatureLoadError('Could not load this feature', { cause });
      }
    }));

  return function DeferredComponent({
    featureProps,
    onDismiss,
  }: {
    featureProps: P;
    onDismiss?: () => void;
  }) {
    const [Component, setComponent] = useState(getComponent);
    return (
      <LoadBoundary
        onRetry={() => setComponent(getComponent)}
        onDismiss={onDismiss}
      >
        <Suspense fallback={null}>
          <Component featureProps={featureProps} />
        </Suspense>
      </LoadBoundary>
    );
  };
}

function workspace<T extends AnyWorkspace['type']>(
  name: T,
  load: () => Promise<WorkspacePlugin<T>>
) {
  let loaded: WorkspacePlugin<T> | undefined;
  let loading: Promise<WorkspacePlugin<T>> | undefined;
  const loadOnce = () =>
    (loading ??= load()
      .then((plugin) => (loaded = plugin))
      .catch((error) => {
        loading = undefined;
        throw error;
      }));
  const LazyProvider = deferredComponent(
    async () => (await loadOnce()).provider
  );
  const LazyContent = deferredComponent(async () => (await loadOnce()).content);
  const LazyHeader = deferredComponent(async () => (await loadOnce()).header);
  // A lazy component is empty for a moment even when its code is there already.
  // The choice can't change later: that would mount the component again
  const useLoaded = () => useState(loaded)[0];
  return {
    name,
    provider: function WorkspaceProvider(
      props: React.PropsWithChildren<WorkspacePluginProps<T>>
    ) {
      const Provider = useLoaded()?.provider;
      return Provider ? (
        <Provider {...props} />
      ) : (
        <LazyProvider featureProps={props} />
      );
    },
    content: function WorkspaceContent(props: WorkspacePluginProps<T>) {
      const Content = useLoaded()?.content;
      return Content ? (
        <Content {...props} />
      ) : (
        <LazyContent featureProps={props} />
      );
    },
    header: function WorkspaceHeader(props: PluginHeaderProps<T>) {
      const Header = useLoaded()?.header;
      return Header ? (
        <Header {...props} />
      ) : (
        <LazyHeader featureProps={props} />
      );
    },
    preload: () => {
      loadOnce().catch(() => {
        // Opening the tab loads it again and shows the error
      });
    },
  };
}

export const CollectionWorkspace = workspace(
  'Collection',
  // @ts-expect-error the bundler resolves this path, see compass/src/main/index.ts
  async () => (await import('./collection-workspace')).CollectionWorkspace
);

export const PerformanceWorkspace = workspace(
  'Performance',
  async () => (await import('@mongodb-js/compass-serverstats')).WorkspaceTab
);
const loadShell = async () =>
  (await import('@mongodb-js/compass-shell')).WorkspaceTab;
export const ShellWorkspace = workspace('Shell', loadShell);

// The buttons are in packages that do not know how workspaces are loaded
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerover',
    ({ target }) => {
      if (
        target instanceof Element &&
        target.closest(
          '[data-testid$="open-shell-action"], [data-testid$="open-shell-button"]'
        )
      ) {
        void loadShell().catch(() => undefined);
      }
    },
    { passive: true }
  );
}
export const DataModelingWorkspaceTab = workspace(
  'Data Modeling',
  async () =>
    (await import('@mongodb-js/compass-data-modeling')).DataModelingWorkspaceTab
);

function DeferredProvider({
  children,
}: React.PropsWithChildren<CollectionTabPluginMetadata>) {
  return <>{children}</>;
}

function collectionTab<T extends 'Aggregations' | 'Validation'>(
  name: T,
  load: () => Promise<{
    provider: React.ComponentType<
      React.PropsWithChildren<CollectionTabPluginMetadata>
    >;
    content: React.ComponentType<CollectionTabPluginMetadata>;
  }>
) {
  const Tab = deferredComponent(async () => {
    const { provider: Provider, content: Content } = await load();
    return (props: CollectionTabPluginMetadata) => (
      <Provider {...props}>
        <Content {...props} />
      </Provider>
    );
  });
  return {
    name,
    provider: DeferredProvider,
    header: () => (
      <div
        onPointerEnter={() => {
          void load().catch(() => undefined);
        }}
        data-testid={`${name.toLowerCase()}-tab-title`}
      >
        {name}
      </div>
    ),
    content: (props: CollectionTabPluginMetadata) => (
      <Tab featureProps={props} />
    ),
  };
}
export const CompassAggregationsPlugin = collectionTab(
  'Aggregations',
  async () =>
    (await import('@mongodb-js/compass-aggregations')).CompassAggregationsPlugin
);
export const CompassSchemaValidationPlugin = collectionTab(
  'Validation',
  async () =>
    (await import('@mongodb-js/compass-schema-validation'))
      .CompassSchemaValidationPlugin
);

// The menu selects Schema and opens its legacy dialog with one event.
// The registry owns the store across tab switches, including unmounts.
const pendingShare = new WeakSet<AppRegistry>();
let schemaPlugin:
  Promise<typeof import('@mongodb-js/compass-schema')> | undefined;

function loadSchemaPlugin() {
  return (schemaPlugin ??= import('@mongodb-js/compass-schema').catch(
    (error) => {
      schemaPlugin = undefined;
      throw error;
    }
  ));
}

function preloadSchema() {
  void loadSchemaPlugin().catch(() => undefined);
}

function SchemaHeader() {
  const registry = useLocalAppRegistry();
  useEffect(() => {
    if (schemaPlugin || typeof window.requestIdleCallback !== 'function') {
      return;
    }
    const handle = window.requestIdleCallback(preloadSchema);
    return () => window.cancelIdleCallback(handle);
  }, []);
  useLayoutEffect(() => {
    const share = () => {
      if (!registry.getPlugin('CompassSchemaPlugin.Plugin'))
        pendingShare.add(registry);
    };
    registry.on('menu-share-schema-json', share);
    return () => {
      registry.removeListener('menu-share-schema-json', share);
    };
  }, [registry]);
  return (
    <div onPointerEnter={preloadSchema} data-testid="schema-tab-title">
      Schema
    </div>
  );
}

const Schema = deferredComponent(async () => {
  const {
    CompassSchemaPlugin: { provider: Provider, content: Content },
  } = await loadSchemaPlugin();
  function SchemaTab(props: CollectionTabPluginMetadata) {
    const registry = useLocalAppRegistry();
    useLayoutEffect(() => {
      if (pendingShare.delete(registry))
        registry.emit('menu-share-schema-json');
    }, [registry]);
    return (
      <Provider {...props}>
        <Content />
      </Provider>
    );
  }
  return SchemaTab;
});

type CollectionTab = {
  name: 'Schema';
  provider: typeof DeferredProvider;
  header: React.FunctionComponent;
  content: React.FunctionComponent<CollectionTabPluginMetadata>;
};

export const CompassSchemaPlugin = {
  name: 'Schema',
  provider: DeferredProvider,
  header: SchemaHeader,
  content: (props: CollectionTabPluginMetadata) => (
    <Schema featureProps={props} />
  ),
} satisfies CollectionTab;

function modal<P extends object>(
  useRegistry: () => AppRegistry,
  events: string[],
  load: () => Promise<React.ComponentType<P>>,
  pluginName?: string
) {
  const Modal = deferredComponent(async () => {
    const Plugin = await load();
    return ({
      pluginProps,
      replay,
    }: {
      pluginProps: P;
      replay: () => void;
    }) => (
      <>
        <Plugin {...pluginProps} />
        <OnMount replay={replay} />
      </>
    );
  });
  return function DeferredModal(props: P) {
    const registry = useRegistry();
    const [requested, setRequested] = useState(false);
    const stopListening = useRef<() => void>(() => undefined);
    const queue = useRef<{ event: string; args: unknown[] }[]>([]);

    // The plugin subscribes during render. Keep the temporary listeners
    // until that render commits, then replay the opening commands in order.
    useLayoutEffect(() => {
      const listeners = events.map((event) => {
        function open(...args: unknown[]) {
          // Kept by the registry of an unmounted tab, it still listens itself
          if (!pluginName || !registry.getPlugin(`${pluginName}.Plugin`)) {
            queue.current.push({ event, args });
          }
          setRequested(true);
        }
        registry.on(event, open);
        return () => {
          registry.removeListener(event, open);
        };
      });
      const remove = () => listeners.forEach((unsubscribe) => unsubscribe());
      stopListening.current = remove;
      return remove;
    }, [registry]);
    function replay() {
      stopListening.current();
      for (const { event, args } of queue.current.splice(0)) {
        registry.emit(event, ...args);
      }
    }
    return requested ? (
      <Modal
        featureProps={{ pluginProps: props, replay }}
        onDismiss={() => {
          queue.current.length = 0;
          setRequested(false);
        }}
      />
    ) : null;
  };
}

function OnMount({ replay }: { replay: () => void }) {
  useLayoutEffect(replay, [replay]);
  return null;
}

export const ImportPlugin = modal(
  useGlobalAppRegistry,
  ['open-import'],
  async () => (await import('@mongodb-js/compass-import-export')).ImportPlugin
);
export const ExportPlugin = modal(
  useGlobalAppRegistry,
  ['open-export'],
  async () => (await import('@mongodb-js/compass-import-export')).ExportPlugin
);
export const CreateViewPlugin = modal(
  useGlobalAppRegistry,
  ['open-create-view'],
  async () =>
    (await import('@mongodb-js/compass-aggregations')).CreateViewPlugin
);
const loadExportToLanguagePlugin = async () =>
  (await import('@mongodb-js/compass-export-to-language'))
    .ExportToLanguagePlugin;
export const ExportToLanguageCollectionTabModal =
  modal<CollectionTabPluginMetadata>(
    useLocalAppRegistry,
    ['open-query-export-to-language', 'open-aggregation-export-to-language'],
    loadExportToLanguagePlugin,
    'ExportToLanguage'
  );

function preloadOnFeatureIntent({ target }: Event) {
  if (!(target instanceof Element)) {
    return;
  }
  if (target.closest('[aria-label="Data Modeling"]')) {
    DataModelingWorkspaceTab.preload();
  } else if (
    target.closest('[data-testid="crud-export-collection-show-actions"]')
  ) {
    void loadExportToLanguagePlugin().catch(() => {
      // Opening the modal will surface a load failure.
    });
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerover', preloadOnFeatureIntent, {
    passive: true,
  });
  document.addEventListener('focusin', preloadOnFeatureIntent);
}
export const ExplainPlanCollectionTabModal = modal<CollectionTabPluginMetadata>(
  useLocalAppRegistry,
  ['open-explain-plan-modal'],
  async () =>
    (await import('@mongodb-js/compass-explain-plan')).ExplainPlanModalPlugin,
  'ExplainPlanModal'
);

const loadNamespaces = () =>
  import('@mongodb-js/compass-databases-collections');
export const DatabasesWorkspaceTab = workspace(
  'Databases',
  async () => (await loadNamespaces()).DatabasesWorkspaceTab
);
export const CollectionsWorkspaceTab = workspace(
  'Collections',
  async () => (await loadNamespaces()).CollectionsWorkspaceTab
);
export const CreateNamespacePlugin = modal(
  useGlobalAppRegistry,
  ['open-create-database', 'open-create-collection'],
  async () => (await loadNamespaces()).CreateNamespacePlugin
);
export const DropNamespacePlugin = modal(
  useGlobalAppRegistry,
  ['open-drop-database', 'open-drop-collection'],
  async () => (await loadNamespaces()).DropNamespacePlugin
);
export const RenameCollectionPlugin = modal(
  useGlobalAppRegistry,
  ['open-rename-collection'],
  async () => (await loadNamespaces()).RenameCollectionPlugin
);
export const MyQueriesWorkspace = workspace(
  'My Queries',
  async () =>
    (await import('@mongodb-js/compass-saved-aggregations-queries'))
      .WorkspaceTab
);
export const CompassSettingsPlugin = modal(
  useGlobalAppRegistry,
  ['open-compass-settings'],
  async () => {
    const { CompassSettingsPlugin: Plugin, FieldValueConnectionsProvider } =
      await import('@mongodb-js/compass-settings');
    return function SettingsWithConnections() {
      const connections = useConnectionsList(
        ({ info }) => !!info.savedConnectionType
      );
      return (
        <FieldValueConnectionsProvider
          value={connections.map(({ info, title }) => ({ id: info.id, title }))}
        >
          <Plugin />
        </FieldValueConnectionsProvider>
      );
    };
  }
);
