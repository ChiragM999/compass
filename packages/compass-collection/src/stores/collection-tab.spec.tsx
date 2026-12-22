import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import { connect } from 'react-redux';
import { createStore } from 'redux';
import {
  act,
  cleanup,
  createPluginTestHelpers,
  fireEvent,
  within,
  screen,
  userEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import {
  registerCompassPlugin,
  useLocalAppRegistry,
} from '@mongodb-js/compass-app-registry';
import type Collection from '@mongodb-js/mongodb-collection-model';
import type { CollectionMetadata } from '@mongodb-js/mongodb-collection-model';
import type { ConnectionInfo } from '@mongodb-js/connection-info';
import type { CollectionSubtab } from '@mongodb-js/workspace-info';
import {
  usePreference,
  type AllPreferences,
} from '@mongodb-js/compass-preferences-model/provider';
import {
  WorkspacesServiceProvider,
  type WorkspacesService,
} from '@mongodb-js/compass-workspaces/provider';
import {
  ConfirmationModalArea,
  ToastArea,
} from '@mongodb-js/compass-components';
import { ExperimentTestNames } from '@mongodb-js/compass-telemetry/provider';
import { WorkspaceTab, CollectionTabsProvider } from '..';
import CollectionTab from '../components/collection-tab';
import type { CollectionTabPlugin } from '../components/collection-tab-provider';

const metadata: CollectionMetadata = {
  namespace: 'test.foo',
  isReadonly: false,
  isTimeSeries: false,
  isClustered: false,
  isFLE: false,
  isSearchIndexesSupported: false,
  isDataLake: false,
  isAtlas: false,
  serverVersion: '8.0.0',
};
const resetToast = 'Collection changed. This tab was reset.';
const changedToast = 'Collection changed';

const connection: ConnectionInfo = {
  id: 'test-connection',
  connectionOptions: { connectionString: 'mongodb://localhost:27017' },
};

// eslint-disable-next-line @typescript-eslint/require-await
async function* cursorOf(documents: unknown[]) {
  yield* documents;
}

// Exercise the collection plugin's public eligibility prop without loading the CRUD plugin.
function GeneratorEntry({
  isMockDataGeneratorEligible,
}: CollectionMetadata & {
  isMockDataGeneratorEligible?: boolean;
}) {
  const appRegistry = useLocalAppRegistry();
  return isMockDataGeneratorEligible ? (
    <button onClick={() => appRegistry.emit('open-mock-data-generator-modal')}>
      Generate mock data script
    </button>
  ) : null;
}
const modals = [GeneratorEntry];
function QueryBar({ children }: React.PropsWithChildren<CollectionMetadata>) {
  return <>{children}</>;
}

describe('Collection tab mock data generator integration', function () {
  const sandbox = sinon.createSandbox();
  const sampleCursor = sandbox.stub();
  const fetchMetadata = sandbox.stub();
  const ensureAiFeatureAccess = sandbox.stub();
  const getMockDataSchema = sandbox.stub();
  const assignExperiment = sandbox.stub();
  const getAssignment = sandbox.stub();
  const openCollectionWorkspaceSubtab = sandbox.stub();
  const workspaces = {
    openCollectionWorkspaceSubtab,
  } as unknown as WorkspacesService;
  const collectionModel = {
    fetchMetadata,
    avg_document_size: 64,
    validation: { validator: { $jsonSchema: { bsonType: 'object' } } },
  };

  async function renderCollection(
    preferences: Partial<AllPreferences> = {},
    connectionInfo = connection,
    tabs: React.ComponentProps<typeof CollectionTabsProvider>['tabs'] = []
  ) {
    const helpers = createPluginTestHelpers(
      WorkspaceTab.provider.withMockServices({
        collection: collectionModel,
        dataService: { sampleCursor },
        atlasAiService: { ensureAiFeatureAccess, getMockDataSchema },
        experimentationServices: { assignExperiment, getAssignment },
        workspaces,
      }),
      { namespace: metadata.namespace, tabId: 'test-workspace' }
    );
    return await helpers.renderWithActiveConnection(
      <WorkspacesServiceProvider value={workspaces}>
        <ToastArea />
        <ConfirmationModalArea />
        <CollectionTabsProvider modals={modals} queryBar={QueryBar} tabs={tabs}>
          <CollectionTab
            namespace={metadata.namespace}
            tabId="test-workspace"
            subTab="Documents"
          />
        </CollectionTabsProvider>
      </WorkspacesServiceProvider>,
      connectionInfo,
      {
        preferences: {
          enableGenAIFeatures: true,
          enableGenAIFeaturesAtlasOrg: true,
          enableMockDataGenerator: true,
          ...preferences,
        },
      }
    );
  }

  beforeEach(function () {
    sampleCursor.returns(
      cursorOf([{ name: 'Ada', address: { city: 'London' } }])
    );
    fetchMetadata.resolves(metadata);
    ensureAiFeatureAccess.resolves();
    getMockDataSchema.resolves({ fields: [] });
    assignExperiment.resolves(null);
    getAssignment.resolves(null);
  });

  afterEach(function () {
    cleanup();
    sandbox.reset();
  });

  async function expectEntry() {
    return await screen.findByRole('button', {
      name: 'Generate mock data script',
    });
  }

  async function openGenerator() {
    userEvent.click(await expectEntry());
    await waitFor(
      () => expect(screen.getByTestId('generate-mock-data-modal')).to.be.open
    );
  }

  function deferMetadataRefresh(withCachedMetadata: boolean) {
    const refresh = Promise.withResolvers<CollectionMetadata>();
    fetchMetadata.callsFake(
      ({ onCachedMetadata }: Parameters<Collection['fetchMetadata']>[0]) => {
        if (withCachedMetadata) onCachedMetadata?.(metadata);
        return refresh.promise;
      }
    );
    return refresh;
  }

  it('renders from known metadata while the refresh is pending', async function () {
    const refresh = deferMetadataRefresh(true);
    await renderCollection();
    await expectEntry();
    const tab = screen.getByTestId('collection');
    await act(() =>
      refresh.resolve({ ...metadata, isSearchIndexesSupported: true })
    );
    expect(screen.getByTestId('collection')).to.equal(tab);
    expect(screen.queryByText(resetToast)).not.to.exist;
  });

  it('reactivates child plugins with flags from the refresh', async function () {
    const refresh = deferMetadataRefresh(true);
    const deactivated = sandbox.spy();
    const provider = registerCompassPlugin({
      name: 'MetadataTestDocuments',
      component({ children }: React.PropsWithChildren<CollectionMetadata>) {
        return <>{children}</>;
      },
      activate({ isReadonly }) {
        return {
          store: createStore(() => ({ readOnlyAtActivation: isReadonly })),
          deactivate: deactivated,
        };
      },
    }).withMockServices({}, { disableChildPluginRendering: false });
    const Content = connect(
      (state: { readOnlyAtActivation: boolean }) => state
    )(function Documents({
      readOnlyAtActivation,
    }: {
      readOnlyAtActivation: boolean;
    }) {
      return (
        <p>
          {readOnlyAtActivation
            ? 'Read only at activation'
            : 'Writable at activation'}
        </p>
      );
    });

    await renderCollection({}, connection, [
      {
        name: 'Documents',
        provider,
        content: () => <Content />,
        header: () => null,
      },
    ]);
    await screen.findByText('Writable at activation');
    expect(screen.queryByText(resetToast)).not.to.exist;
    await act(() => refresh.resolve({ ...metadata, isReadonly: true }));
    await screen.findByText('Read only at activation');
    expect(deactivated).to.have.been.calledOnce;
    expect(screen.getAllByText(resetToast)).to.have.lengthOf(1);
  });

  function editableDocumentsTab() {
    const deactivated = sandbox.spy();
    const provider = registerCompassPlugin({
      name: 'EditableDocuments',
      component: ({ children }: React.PropsWithChildren) => <>{children}</>,
      activate: () => ({ store: {}, deactivate: deactivated }),
    }).withMockServices({}, { disableChildPluginRendering: false });

    return {
      deactivated,
      tab: {
        name: 'Documents',
        provider,
        header: () => null,
        content: function Documents({
          isClustered,
          isReadonly,
        }: CollectionMetadata) {
          const [draft, setDraft] = React.useState('');
          const readOnly = usePreference('readOnly');
          return (
            <>
              <input
                aria-label="Filter"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
              <div role="textbox" aria-label="Document" contentEditable />
              {!isReadonly && !readOnly && <button>Add Data</button>}
              {isClustered && <p>Clustered collection</p>}
            </>
          );
        },
      } satisfies CollectionTabPlugin,
    };
  }

  it('keeps a typed filter when late metadata would rebuild the tab', async function () {
    const refresh = deferMetadataRefresh(true);
    const { tab, deactivated } = editableDocumentsTab();
    await renderCollection({}, connection, [tab]);
    const filter = screen.getByRole('textbox', { name: 'Filter' });
    await act(async () => {
      fireEvent.input(filter, { target: { value: '{ typed: 1 }' } });
      refresh.resolve({ ...metadata, isClustered: true });
      await refresh.promise;
    });

    await screen.findByText(changedToast);
    expect(filter).to.have.value('{ typed: 1 }');
    expect(deactivated).not.to.have.been.called;
    expect(screen.queryByText('Clustered collection')).not.to.exist;

    userEvent.click(screen.getByRole('button', { name: 'Reload tab' }));
    const cancel = within(await screen.findByRole('dialog')).getByRole(
      'button',
      { name: 'Cancel' }
    );
    await act(() => userEvent.click(cancel));
    expect(filter).to.have.value('{ typed: 1 }');
    expect(deactivated).not.to.have.been.called;

    userEvent.click(screen.getByRole('button', { name: 'Reload tab' }));
    userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Reload tab',
      })
    );
    await screen.findByText('Clustered collection');
    expect(deactivated).to.have.been.calledOnce;
    expect(screen.getByRole('textbox', { name: 'Filter' })).to.have.value('');
  });

  it('retains the draft and reload control after dismissing a read-only transition', async function () {
    const refresh = deferMetadataRefresh(true);
    const { tab, deactivated } = editableDocumentsTab();
    await renderCollection({}, connection, [tab]);
    const filter = screen.getByRole('textbox', { name: 'Filter' });
    expect(screen.getByRole('button', { name: 'Add Data' })).to.exist;

    fireEvent.input(filter, { target: { value: '{ typed: 1 }' } });
    await act(() =>
      refresh.resolve({ ...metadata, isReadonly: true, sourceName: 'test.src' })
    );
    await screen.findByText(changedToast);
    expect(screen.queryByRole('button', { name: 'Add Data' })).not.to.exist;
    const toast = screen.getByTestId(
      'toast-collection-type-changed-test-workspace'
    );
    userEvent.click(
      within(toast).getByRole('button', { name: 'Close Message' })
    );

    userEvent.click(screen.getByRole('button', { name: 'Reload tab' }));
    const cancel = within(await screen.findByRole('dialog')).getByRole(
      'button',
      { name: 'Cancel' }
    );
    await act(() => userEvent.click(cancel));
    expect(filter).to.have.value('{ typed: 1 }');
    expect(deactivated).not.to.have.been.called;
    expect(screen.getByRole('button', { name: 'Reload tab' })).to.exist;

    await waitFor(() => expect(screen.queryByText(changedToast)).not.to.exist);
    userEvent.click(screen.getByRole('button', { name: 'Reload tab' }));
    userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Reload tab',
      })
    );
    await waitFor(() => expect(deactivated).to.have.been.calledOnce);
    expect(screen.queryByRole('button', { name: 'Reload tab' })).not.to.exist;
    expect(screen.queryByRole('button', { name: 'Add Data' })).not.to.exist;
  });

  it('protects contenteditable input even when the editor stops key propagation', async function () {
    const refresh = deferMetadataRefresh(true);
    const { tab, deactivated } = editableDocumentsTab();
    await renderCollection({}, connection, [tab]);
    const editor = screen.getByRole('textbox', { name: 'Document' });
    editor.addEventListener('keydown', (event) => event.stopPropagation(), {
      once: true,
    });
    fireEvent.keyDown(editor, { key: 'a' });
    await act(() => refresh.resolve({ ...metadata, isClustered: true }));

    await screen.findByText(changedToast);
    expect(deactivated).not.to.have.been.called;
    expect(screen.getByRole('textbox', { name: 'Document' })).to.equal(editor);
  });

  it('keeps the tab when a command opens the insert dialog outside the tab', async function () {
    const refresh = deferMetadataRefresh(true);
    const { tab, deactivated } = editableDocumentsTab();
    let openFromCommand: (() => void) | undefined;
    const Content = tab.content;
    tab.content = function Documents(props) {
      const registry = useLocalAppRegistry();
      React.useEffect(() => {
        openFromCommand = () => registry.emit('collection-tab-interacted');
      }, [registry]);
      return <Content {...props} />;
    };
    await renderCollection({}, connection, [tab]);
    expect(openFromCommand).to.be.a('function');
    openFromCommand?.();
    await act(() => refresh.resolve({ ...metadata, isClustered: true }));

    await screen.findByText(changedToast);
    expect(deactivated).not.to.have.been.called;
  });

  it('waits for metadata when there is no cached listing', async function () {
    const refresh = deferMetadataRefresh(false);
    await renderCollection();
    expect(screen.queryByTestId('collection')).not.to.exist;
    await act(() => refresh.resolve({ ...metadata, isReadonly: true }));
    await screen.findByTestId('collection');
    expect(screen.queryByText(resetToast)).not.to.exist;
  });

  it('logs a failed refresh and keeps the collection open', async function () {
    const refresh = deferMetadataRefresh(true);
    const error = new Error('Metadata refresh failed');
    const { logger } = await renderCollection();
    const logDebug = sandbox.spy(logger, 'debug');
    await expectEntry();
    await act(() => refresh.reject(error));
    expect(logDebug).to.have.been.calledWith(
      'Failed to fetch collection metadata',
      { namespace: metadata.namespace, error }
    );
    expect(screen.getByTestId('collection')).to.exist;
  });

  it('does not analyze when a collection opens and shows the menu item on eligibility alone', async function () {
    await renderCollection();
    await expectEntry();
    await waitFor(() => {
      expect(fetchMetadata).to.have.been.called;
    });
    expect(sampleCursor).not.to.have.been.called;
    expect(assignExperiment).not.to.have.been.called;
    expect(getAssignment).not.to.have.been.called;
  });

  it('analyzes when the generator opens without experiment assignment', async function () {
    await renderCollection();
    await openGenerator();
    expect(ensureAiFeatureAccess).to.have.been.calledOnce;
    expect(assignExperiment).not.to.have.been.called;
    expect(getAssignment).not.to.have.been.called;
    expect(sampleCursor).to.have.been.calledOnceWith(
      metadata.namespace,
      { size: 100 },
      sinon.match.has('maxTimeMS'),
      sinon.match({
        fallbackReadPreference: 'secondaryPreferred',
        abortSignal: sinon.match.instanceOf(AbortSignal),
      })
    );
    await waitFor(() => {
      expect(screen.getByTestId('raw-schema-confirmation')).to.exist;
    });
    expect(screen.queryByTestId('schema-analysis-error-banner')).not.to.exist;
  });

  for (const aiOptedIn of [false, true]) {
    it(`tracks entry before AI access completes with opt-in status ${aiOptedIn}`, async function () {
      let allowAccess!: () => void;
      ensureAiFeatureAccess.returns(
        new Promise<void>((resolve) => {
          allowAccess = resolve;
        })
      );
      const { track, preferences } = await renderCollection({
        optInGenAIFeatures: aiOptedIn,
      });
      const entryEvent = track.withArgs('Mock Data Generator Clicked');
      const firstScreenEvent = track.withArgs(
        'Mock Data Generator Screen Viewed',
        { screen: 'SCHEMA_CONFIRMATION' }
      );

      await expectEntry();
      expect(entryEvent).not.to.have.been.called;
      userEvent.click(await expectEntry());
      await waitFor(() => {
        expect(entryEvent).to.have.been.calledOnceWithExactly(
          'Mock Data Generator Clicked',
          { ai_opted_in: aiOptedIn }
        );
      });
      expect(ensureAiFeatureAccess).to.have.been.calledOnce;
      expect(screen.queryByTestId('generate-mock-data-modal')).to.not.exist;
      expect(firstScreenEvent).not.to.have.been.called;

      await act(async () => {
        await preferences.savePreferences({ optInGenAIFeatures: true });
        allowAccess();
      });
      await waitFor(() => {
        expect(screen.getByTestId('generate-mock-data-modal')).to.be.open;
        expect(firstScreenEvent).to.have.been.calledOnce;
      });
      expect(entryEvent).to.have.been.calledOnceWithExactly(
        'Mock Data Generator Clicked',
        { ai_opted_in: aiOptedIn }
      );
      expect(entryEvent).to.have.been.calledBefore(firstScreenEvent);
    });
  }

  it('reuses completed analysis when the generator reopens', async function () {
    await renderCollection();
    await openGenerator();
    await waitFor(() => expect(sampleCursor).to.have.been.calledOnce);
    userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(
      () => expect(screen.getByTestId('generate-mock-data-modal')).to.be.closed
    );
    userEvent.click(await expectEntry());
    await waitFor(
      () => expect(screen.getByTestId('generate-mock-data-modal')).to.be.open
    );
    expect(sampleCursor).to.have.been.calledOnce;
  });

  for (const error of [
    new DOMException('The operation was aborted', 'AbortError'),
    new Error('Access denied'),
  ]) {
    it(`tracks entry without a first-screen event when AI access fails with ${error.name}`, async function () {
      ensureAiFeatureAccess.rejects(error);
      const { track, logger } = await renderCollection({
        optInGenAIFeatures: false,
      });
      const logError = sandbox.spy(logger.log, 'error');
      userEvent.click(await expectEntry());
      await waitFor(() => {
        expect(logError).to.have.been.called;
        expect(
          track.withArgs('Mock Data Generator Clicked')
        ).to.have.been.calledOnceWithExactly('Mock Data Generator Clicked', {
          ai_opted_in: false,
        });
      });
      expect(track.withArgs('Mock Data Generator Screen Viewed')).not.to.have
        .been.called;
      expect(screen.queryByTestId('generate-mock-data-modal')).to.not.exist;
      expect(sampleCursor).not.to.have.been.called;
    });
  }

  it('preserves Search Activation assignments on Atlas', async function () {
    await renderCollection(
      {},
      {
        ...connection,
        atlasMetadata: {
          clusterName: 'cluster',
          supports: { globalWrites: false, rollingIndexes: true },
        } as ConnectionInfo['atlasMetadata'],
      }
    );
    await expectEntry();
    expect(assignExperiment).to.have.been.calledOnce;
    expect(assignExperiment).to.have.been.calledWith(
      ExperimentTestNames.searchActivationProgramP2,
      { team: 'Search Web Platform' }
    );
  });

  it('does not block the generator if Search Activation assignment fails', async function () {
    assignExperiment.rejects(new Error('Assignment failed'));
    await renderCollection(
      {},
      {
        ...connection,
        atlasMetadata: {
          clusterName: 'cluster',
          supports: { globalWrites: false, rollingIndexes: true },
        } as ConnectionInfo['atlasMetadata'],
      }
    );
    await expectEntry();
  });

  it('preserves subtab navigation from app events', async function () {
    const { localAppRegistry } = await renderCollection();
    await act(() => localAppRegistry.emit('open-create-index-modal'));
    expect(openCollectionWorkspaceSubtab).to.have.been.calledWith(
      'test-workspace',
      'Indexes'
    );
  });

  for (const [name, overrides] of [
    ['read-only', { isReadonly: true }],
    ['time-series', { isTimeSeries: true }],
    ['view', { sourceName: 'test.source' }],
  ] as const) {
    it(`does not expose the generator for a ${name} collection`, async function () {
      fetchMetadata.resolves({ ...metadata, ...overrides });
      await renderCollection();
      await screen.findByTestId('collection');
      expect(
        screen.queryByRole('button', { name: 'Generate mock data script' })
      ).not.to.exist;
      expect(sampleCursor).not.to.have.been.called;
    });
  }

  it('does not sample on document-inserted or import-finished events', async function () {
    const { globalAppRegistry } = await renderCollection();
    await expectEntry();
    for (const event of ['document-inserted', 'import-finished']) {
      await act(() =>
        globalAppRegistry.emit(
          event,
          { ns: metadata.namespace },
          { connectionId: connection.id }
        )
      );
    }
    expect(sampleCursor).not.to.have.been.called;
  });

  for (const preferences of [
    { enableGenAIFeatures: false },
    { enableGenAIFeaturesAtlasOrg: false },
    { readOnly: true },
  ]) {
    it(`does not sample on eligibility preference changes: ${JSON.stringify(
      preferences
    )}`, async function () {
      const result = await renderCollection(preferences);
      await screen.findByTestId('collection');
      expect(
        screen.queryByRole('button', { name: 'Generate mock data script' })
      ).not.to.exist;
      await act(() =>
        result.preferences.savePreferences({
          enableGenAIFeatures: true,
          enableGenAIFeaturesAtlasOrg: true,
          readOnly: false,
          enableMockDataGenerator: true,
        })
      );
      await expectEntry();
      expect(sampleCursor).not.to.have.been.called;
    });
  }

  it('cancels in-flight analysis when AI features are disabled', async function () {
    sampleCursor.returns({
      [Symbol.asyncIterator]: () => ({
        async next() {
          return new Promise<{ done: false }>(() => {});
        },
      }),
    });
    const result = await renderCollection();
    await openGenerator();
    await waitFor(() => expect(sampleCursor).to.have.been.calledOnce);
    const signal = sampleCursor.firstCall.args[3].abortSignal as AbortSignal;
    await act(() =>
      result.preferences.savePreferences({ enableGenAIFeatures: false })
    );
    expect(signal.aborted).to.equal(true);
    expect(screen.getByTestId('generate-mock-data-modal')).to.be.closed;
  });

  it('shows an error in the modal when the collection is empty and recovers on retry', async function () {
    sampleCursor.onFirstCall().returns(cursorOf([]));
    await renderCollection();
    await openGenerator();
    await waitFor(() => {
      expect(screen.getByTestId('schema-analysis-error-banner')).to.exist;
    });
    expect(
      await screen.findByTestId('schema-analysis-error-banner')
    ).to.include.text('No documents found');
    userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Retry' })).not.to.exist;
    });
    expect(sampleCursor).to.have.been.calledTwice;
  });

  it('shows an error in the modal when nesting depth exceeds the limit', async function () {
    sampleCursor.returns(
      cursorOf([
        { a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } },
      ])
    );
    await renderCollection();
    await openGenerator();
    await waitFor(() => {
      expect(screen.getByTestId('schema-analysis-error-banner')).to.exist;
    });
    expect(
      await screen.findByTestId('schema-analysis-error-banner')
    ).to.include.text('nesting depth');
  });

  it('does not sample if metadata arrives after the workspace closes', async function () {
    let resolveMetadata!: (value: CollectionMetadata) => void;
    fetchMetadata.returns(
      new Promise((resolve) => {
        resolveMetadata = resolve;
      })
    );
    const { unmount } = await renderCollection();
    unmount();
    await act(async () => {
      resolveMetadata(metadata);
      await Promise.resolve();
    });
    expect(sampleCursor).not.to.have.been.called;
  });

  it('handles a metadata failure without exposing the generator', async function () {
    fetchMetadata.rejects(new Error('Metadata unavailable'));
    await renderCollection();
    expect(screen.queryByRole('button', { name: 'Generate mock data script' }))
      .not.to.exist;
    expect(sampleCursor).not.to.have.been.called;
  });

  it('cancels sampling when the collection workspace closes', async function () {
    sampleCursor.returns({
      [Symbol.asyncIterator]: () => ({
        async next() {
          return new Promise<{ done: false }>(() => {});
        },
      }),
    });
    const { unmount } = await renderCollection();
    await openGenerator();
    await waitFor(() => expect(sampleCursor).to.have.been.calledOnce);
    const signal = sampleCursor.firstCall.args[3].abortSignal as AbortSignal;
    unmount();
    expect(signal.aborted).to.equal(true);
  });

  it('cancels generation when the collection workspace closes', async function () {
    getMockDataSchema.returns(new Promise(() => {}));
    const { unmount } = await renderCollection();
    await openGenerator();
    await waitFor(() => expect(sampleCursor).to.have.been.calledOnce);
    userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(getMockDataSchema).to.have.been.calledOnce);
    const signal = getMockDataSchema.firstCall.args[0].signal as AbortSignal;
    unmount();
    expect(signal.aborted).to.equal(true);
  });
});

describe('Collection tab sub-tabs', function () {
  afterEach(cleanup);

  it('keeps only visited Documents and Aggregations mounted', async function () {
    const mounted = new Set<CollectionSubtab>();
    const names: CollectionSubtab[] = ['Documents', 'Aggregations', 'Schema'];
    const tabs = names.map((name) => ({
      name,
      provider: ({ children }: React.PropsWithChildren<CollectionMetadata>) => (
        <>{children}</>
      ),
      content: function Content() {
        React.useEffect(() => {
          mounted.add(name);
          return () => {
            mounted.delete(name);
          };
        }, []);
        return <div>{name} content</div>;
      },
      header: () => <>{name}</>,
    }));
    let select: (subTab: CollectionSubtab) => void = () => undefined;
    function Subtabs() {
      const [subTab, setSubTab] = React.useState<CollectionSubtab>('Schema');
      React.useEffect(() => {
        select = setSubTab;
      }, []);
      return (
        <CollectionTab
          namespace={metadata.namespace}
          tabId="test-workspace"
          subTab={subTab}
        />
      );
    }

    const helpers = createPluginTestHelpers(
      WorkspaceTab.provider.withMockServices({
        collection: { fetchMetadata: () => Promise.resolve(metadata) },
        dataService: {},
        atlasAiService: {},
        experimentationServices: {},
        workspaces: {},
      }),
      { namespace: metadata.namespace, tabId: 'test-workspace' }
    );
    await helpers.renderWithActiveConnection(
      <CollectionTabsProvider tabs={tabs} queryBar={QueryBar}>
        <Subtabs />
      </CollectionTabsProvider>,
      connection
    );
    await screen.findByText('Schema content');
    expect([...mounted]).to.deep.eq(['Schema']);

    act(() => select('Documents'));
    expect([...mounted]).to.deep.eq(['Documents']);
    act(() => select('Aggregations'));
    expect([...mounted]).to.deep.eq(['Documents', 'Aggregations']);
    act(() => select('Schema'));
    expect([...mounted]).to.deep.eq(['Documents', 'Aggregations', 'Schema']);
    act(() => select('Documents'));
    expect([...mounted]).to.deep.eq(['Documents', 'Aggregations']);
    expect(screen.getByTestId('documents-content')).to.exist;
    expect(screen.queryByTestId('aggregations-content')).to.not.exist;
  });
});
