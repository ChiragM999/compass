import type { Store } from 'redux';
import { createStore, applyMiddleware } from 'redux';
import thunk from 'redux-thunk';
import { expect } from 'chai';
import { spy } from 'sinon';
import React from 'react';
import {
  screen,
  userEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';

import type { Document } from 'mongodb';
import HadronDocument from '@mongodb-js/hadron-document';
import { omit } from 'lodash';
import { EJSON } from 'bson';
import { defaultPreferencesInstance } from '@mongodb-js/compass-preferences-model';
import { createNoopLogger } from '@mongodb-js/compass-logging/provider';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import {
  prepareProductionUnlock,
  setProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import { mockDataService } from '../../test/mocks/data-service';
import configureStore, { renderWithStore } from '../../test/configure-store';
import rootReducer from '../modules';
import type { AggregationsStore } from '../stores/store';
import { editPipeline } from './workspace';
import { countDocuments } from './count-documents';
import type { DataService } from './data-service';
import type { State as AggregateState } from './aggregation';
import reducer, {
  runAggregation,
  retryAggregation,
  fetchNextPage,
  fetchPrevPage,
  cancelAggregation,
  changeViewType,
} from './aggregation';
import { PipelineBuilder } from './pipeline-builder/pipeline-builder';
import { changeStageValue } from './pipeline-builder/stage-editor';
import type { RootState } from '.';

const getMockedStore = (
  aggregation: AggregateState,
  dataService: DataService
): Store<RootState> => {
  const mockedState = {
    aggregationWorkspaceId: '0',
    aggregation,
    dataService: { dataService },
  };
  return createStore(
    rootReducer,
    mockedState,
    applyMiddleware(
      thunk.withExtraArgument({
        preferences: defaultPreferencesInstance,
        logger: createNoopLogger(),
        track: createNoopTrack(),
        connectionInfoRef: { current: {} },
      })
    )
  );
};

const hadronDocsToJsonDocs = (docs: HadronDocument[]) => {
  return docs.map((doc) => {
    return EJSON.serialize(doc.generateOriginalObject());
  });
};

describe('aggregation module', function () {
  it('should return the initial state', function () {
    expect(reducer(undefined, {} as any)).to.deep.equal({
      pipeline: [],
      documents: [],
      page: 1,
      limit: 20,
      isLast: false,
      loading: false,
      resultsViewType: 'document',
    });
  });

  it('runs an aggregation', async function () {
    const mockDocuments = [{ id: 1 }, { id: 2 }];
    const stopPreview = spy(PipelineBuilder.prototype, 'stopPreview');
    const store: AggregationsStore = (
      await configureStore(
        { pipeline: [] },
        {
          aggregate() {
            return Promise.resolve(mockDocuments);
          },
        }
      )
    ).plugin.store;

    stopPreview.resetHistory();
    await store.dispatch(runAggregation() as any);
    const aggregation = store.getState().aggregation;

    expect(stopPreview).to.have.been.calledOnce;
    stopPreview.restore();

    expect(omit(aggregation, 'documents')).to.deep.equal({
      pipeline: [],
      isLast: true,
      page: 1,
      limit: 20,
      loading: false,
      error: undefined,
      abortController: undefined,
      previousPageData: undefined,
      resultsViewType: 'document',
    });

    expect(hadronDocsToJsonDocs(aggregation.documents)).to.deep.equal(
      mockDocuments
    );
  });

  it('cancels an aggregation', async function () {
    const documents = [{ id: 5 }, { id: 6 }, { id: 7 }, { id: 8 }].map(
      (doc) => new HadronDocument(doc)
    );
    const store = getMockedStore(
      {
        pipeline: [],
        isLast: false,
        loading: false,
        documents,
        limit: 4,
        page: 2,
        resultsViewType: 'document',
      },
      {
        aggregate() {
          throw new DOMException('This operation was aborted', 'AbortError');
        },
        isCancelError() {
          return true;
        },
      } as any
    );

    store.dispatch(fetchNextPage() as any);
    await store.dispatch(cancelAggregation() as any);

    expect(store.getState().aggregation).to.deep.equal({
      pipeline: [],
      documents,
      isLast: false,
      page: 2,
      limit: 4,
      loading: false,
      error: undefined,
      abortController: undefined,
      previousPageData: undefined,
      resultsViewType: 'document',
    });
  });

  describe('paginates data', function () {
    it('runs aggregation when fetching nextPage', async function () {
      const mockDocuments = [{ id: 9 }, { id: 10 }, { id: 11 }, { id: 12 }];
      const store = getMockedStore(
        {
          pipeline: [],
          isLast: false,
          loading: false,
          documents: [{ id: 5 }, { id: 6 }, { id: 7 }, { id: 8 }].map(
            (doc) => new HadronDocument(doc)
          ),
          limit: 4,
          page: 2,
          resultsViewType: 'document',
        },
        {
          aggregate() {
            return Promise.resolve(mockDocuments);
          },
        } as any
      );

      await store.dispatch(fetchNextPage() as any);
      const aggregation = store.getState().aggregation;

      expect(omit(aggregation, 'documents')).to.deep.equal({
        pipeline: [],
        isLast: true,
        page: 3,
        limit: 4,
        loading: false,
        error: undefined,
        abortController: undefined,
        previousPageData: undefined,
        resultsViewType: 'document',
      });

      expect(hadronDocsToJsonDocs(aggregation.documents)).to.deep.equal(
        mockDocuments
      );
    });
    it('does not run aggregation when fetching nextPage on last page', async function () {
      const aggregateSpy = spy();
      const store = getMockedStore(
        {
          pipeline: [],
          isLast: true,
          loading: false,
          documents: [{ id: 1 }, { id: 2 }, { id: 3 }].map(
            (doc) => new HadronDocument(doc)
          ),
          limit: 4,
          page: 1,
          resultsViewType: 'document',
        },
        {
          aggregate: aggregateSpy,
        } as any
      );
      await store.dispatch(fetchNextPage() as any);
      expect(aggregateSpy.callCount).to.equal(0);
    });
    it('runs aggregation when fetching prevPage', async function () {
      const mockDocuments = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
      const store = getMockedStore(
        {
          pipeline: [],
          isLast: false,
          loading: false,
          documents: [{ id: 5 }, { id: 6 }, { id: 7 }, { id: 8 }].map(
            (doc) => new HadronDocument(doc)
          ),
          limit: 4,
          page: 2,
          resultsViewType: 'document',
        },
        {
          aggregate() {
            return Promise.resolve([...mockDocuments, { id: 5 }]);
          },
        } as any
      );

      await store.dispatch(fetchPrevPage() as any);
      const aggregation = store.getState().aggregation;

      expect(omit(store.getState().aggregation, 'documents')).to.deep.equal({
        pipeline: [],
        isLast: false,
        page: 1,
        limit: 4,
        loading: false,
        error: undefined,
        abortController: undefined,
        previousPageData: undefined,
        resultsViewType: 'document',
      });

      expect(hadronDocsToJsonDocs(aggregation.documents)).to.deep.equal(
        mockDocuments
      );
    });
    it('does not run aggregation when fetching prevPage on first page', async function () {
      const aggregateSpy = spy();
      const store = getMockedStore(
        {
          pipeline: [],
          isLast: false,
          loading: false,
          documents: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }].map(
            (doc) => new HadronDocument(doc)
          ),
          limit: 4,
          page: 1,
          resultsViewType: 'document',
        },
        {
          aggregate: aggregateSpy,
        } as any
      );
      await store.dispatch(fetchPrevPage() as any);
      expect(aggregateSpy.callCount).to.equal(0);
    });
  });
  describe('countDocuments', function () {
    it('does not run or record the count if the user returns to the builder while parsing', async function () {
      const aggregateSpy = spy((_ns: string, _pipeline: Document[]) =>
        Promise.resolve([{ count: 5 }])
      );
      const store: AggregationsStore = (
        await configureStore(
          { pipeline: [] },
          { aggregate: aggregateSpy, isCancelError: (() => true) as any }
        )
      ).plugin.store;

      const countPromise = store.dispatch(countDocuments());
      store.dispatch(editPipeline());
      await countPromise;

      const countCalls = aggregateSpy
        .getCalls()
        .filter(({ args: [, pipeline] }) =>
          pipeline.some((stage) => '$count' in stage)
        );
      expect(countCalls).to.be.empty;
      expect(store.getState().countDocuments).to.deep.equal({
        loading: false,
      });
    });
  });

  describe('with an output stage', function () {
    const pipeline = [{ $out: 'archive' }];

    for (const { operator, output } of [
      { operator: '$out', output: { db: 'reporting', coll: 'archive' } },
      {
        operator: '$merge',
        output: { into: { db: 'reporting', coll: 'archive' } },
      },
    ]) {
      it(`reconfirms the saved Production ${operator} destination after unlocking`, async function () {
        const pipeline = [{ [operator]: output }];
        const aggregate = spy((_ns: string, _stages: Document[]) =>
          Promise.resolve([])
        );
        const writes = () =>
          aggregate
            .getCalls()
            .filter(({ args: [, stages] }) =>
              stages.some((stage) => operator in stage)
            );
        const { plugin } = await renderWithStore(
          React.createElement('div'),
          { pipeline, namespace: 'shop.orders' },
          { ...mockDataService(), aggregate }
        );
        const connectionId = 'TEST';
        const target =
          'Production connection "localhost:27020" · reporting.archive';

        try {
          setProductionProtection(connectionId, true);
          const run = plugin.store.dispatch(runAggregation());
          const runButton = await screen.findByRole('button', {
            name: 'Yes, run pipeline',
          });
          expect(screen.getByText(target)).to.be.visible;
          userEvent.click(runButton);
          await run;
          expect(writes()).to.have.length(0);

          prepareProductionUnlock(connectionId)();
          await plugin.store.dispatch(changeStageValue(0, '"draft"'));
          const canceled = plugin.store.dispatch(retryAggregation());
          const cancelButton = await screen.findByRole('button', {
            name: 'Cancel',
          });
          expect(screen.getByText(target)).to.be.visible;
          expect(writes()).to.have.length(0);
          userEvent.click(cancelButton);
          await canceled;
          expect(writes()).to.have.length(0);

          const confirmed = plugin.store.dispatch(retryAggregation());
          const retryButton = await screen.findByRole('button', {
            name: 'Yes, run pipeline',
          });
          expect(screen.getByText(target)).to.be.visible;
          userEvent.click(retryButton);
          await confirmed;
          expect(
            writes().map(({ args: [namespace, stages] }) => [namespace, stages])
          ).to.deep.equal([['shop.orders', pipeline]]);
        } finally {
          setProductionProtection(connectionId, false);
        }
      });
    }

    for (const [title, collectionInfo, type, mayReplace] of [
      ['exists', () => Promise.resolve({}), 'overwriting', false],
      ['does not exist', () => Promise.resolve(null), 'creating', true],
      [
        'could not be read',
        () => Promise.reject(new Error('timeout')),
        'writing to',
        true,
      ],
    ] as const) {
      it(`asks the server about the $out collection, which ${title}`, async function () {
        const lookup = spy(collectionInfo);
        const { plugin } = await renderWithStore(
          React.createElement('div'),
          { pipeline, namespace: 'shop.orders' },
          { ...mockDataService(), collectionInfo: lookup as any }
        );
        const run = plugin.store.dispatch(runAggregation());
        const { textContent } = await screen.findByTestId(
          'confirmation-description',
          undefined,
          { timeout: 10_000 }
        );
        expect(lookup).to.have.been.calledOnceWith('shop', 'archive');
        expect(textContent).to.contain(`${type} "shop.archive".`);
        expect(
          textContent?.includes(
            'An existing collection with this name would be replaced.'
          )
        ).to.equal(mayReplace);
        userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await run;
      });
    }

    for (const [title, error, message] of [
      [
        'a failure',
        new Error('not enough disk space'),
        'not enough disk space',
      ],
      ['the success', null, 'The results were written to shop.archive.'],
    ] as const) {
      it(`shows ${title} after the tab was closed`, async function () {
        const writes: ((value: Document[] | Promise<Document[]>) => void)[] =
          [];
        const { plugin, localAppRegistry } = await renderWithStore(
          React.createElement('div'),
          { pipeline, namespace: 'shop.orders' },
          {
            ...mockDataService(),
            aggregate: (_ns, stages) =>
              stages.some((stage) => '$out' in stage)
                ? new Promise<Document[]>((resolve) => writes.push(resolve))
                : Promise.resolve([]),
          }
        );
        const run = plugin.store.dispatch(runAggregation());
        userEvent.click(
          await screen.findByRole(
            'button',
            { name: 'Yes, run pipeline' },
            { timeout: 10_000 }
          )
        );
        await waitFor(() => expect(writes).to.have.length(1));
        localAppRegistry.deactivate();
        writes[0](error ? Promise.reject(error) : []);
        await run;
        expect(await screen.findByText(message)).to.exist;
      });
    }
  });

  it('should switch results view type', function () {
    const store = getMockedStore(
      {
        pipeline: [],
        isLast: false,
        loading: false,
        documents: [{ id: 5 }, { id: 6 }, { id: 7 }, { id: 8 }].map(
          (doc) => new HadronDocument(doc)
        ),
        limit: 4,
        page: 2,
        resultsViewType: 'document',
      },
      {} as any
    );

    expect(store.getState().aggregation.resultsViewType).to.equal('document');
    store.dispatch(changeViewType('json'));
    expect(store.getState().aggregation.resultsViewType).to.equal('json');
  });
});
