import { expect } from 'chai';
import { ObjectId } from 'bson';
import type { Document } from 'mongodb';
import Sinon from 'sinon';
import AppRegistry from '@mongodb-js/compass-app-registry';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';
import { QueryTooLargeError } from '@mongodb-js/my-queries-storage/provider';
import { createNoopLogger } from '@mongodb-js/compass-logging/provider';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import { waitFor } from '@mongodb-js/testing-library-compass';
import { mapQueryToFormFields, getDefaultFormFields } from '../utils/query';
import type { QueryProperty } from '../constants/query-properties';
import {
  DEFAULT_FIELD_VALUES,
  DEFAULT_QUERY_VALUES,
} from '../constants/query-bar-store';
import type { QueryBarExtraArgs, RootState } from './query-bar-store';
import { configureStore } from './query-bar-store';
import {
  QueryBarActions,
  applyFilterChange,
  applyFromHistory,
  applyQuery,
  changeField,
  explainQuery,
  openExportToLanguage,
  openQueryElsewhere,
  resetQuery,
  saveRecentAsFavorite,
  dismissQueryTooLarge,
  fetchRecents,
  setQuery,
  unsafeIntegerReceived,
  toggleCondition,
  readConditions,
  finishConditions,
  isConditionBulkWriteBlocked,
} from './query-bar-reducer';

function createStore(
  opts: Partial<RootState['queryBar']> = {},
  services: QueryBarExtraArgs
) {
  return configureStore(opts, services);
}

describe('queryBarReducer', function () {
  let store: ReturnType<typeof createStore>;
  let preferences: PreferencesAccess;
  let loadedDocuments: Document[];
  let services: QueryBarExtraArgs;

  beforeEach(async function () {
    preferences = await createSandboxFromDefaultPreferences();
    loadedDocuments = [];
    services = {
      preferences,
      logger: createNoopLogger(),
      track: createNoopTrack(),
    } as QueryBarExtraArgs;
    services.getLoadedDocuments = () => loadedDocuments;
    store = createStore({}, services);
  });

  afterEach(function () {
    Sinon.restore();
  });

  it('runs only active conditions and blocks bulk writes until a new Find succeeds after restoring', async function () {
    store.dispatch({ type: QueryBarActions.EnableConditions, enabled: true });
    const original =
      '{ $and: [{ city: "Pune, India" }, { total: { $gt: 500 } }] }';
    await store.dispatch(changeField('filter', original));
    const state = store.getState().queryBar;
    const ranges = readConditions(state);
    if (!ranges) throw new Error('Expected separable conditions');
    await store.dispatch(toggleCondition(0, state.fields.filter, ranges));
    await store.dispatch(changeField('filter', '{}'));
    await store.dispatch(applyFromHistory({ filter: { hidden: true } }));
    expect(store.dispatch(resetQuery('crud'))).to.equal(false);
    const applied = await store.dispatch(applyQuery('crud'));
    const staleRevision = store.getState().queryBar.applyId;
    expect(applied && applied.filter).to.deep.equal({
      $and: [{ total: { $gt: 500 } }],
    });
    expect(isConditionBulkWriteBlocked(store.getState().queryBar)).to.equal(
      true
    );
    store.dispatch(finishConditions(true));
    expect(store.getState().queryBar.fields.filter.string).to.equal(original);
    store.dispatch({
      type: QueryBarActions.AcknowledgeConditionFind,
      applyId: staleRevision,
    });
    expect(isConditionBulkWriteBlocked(store.getState().queryBar)).to.equal(
      true
    );
    await store.dispatch(applyQuery('crud'));
    store.dispatch({
      type: QueryBarActions.AcknowledgeConditionFind,
      applyId: store.getState().queryBar.applyId,
    });
    expect(isConditionBulkWriteBlocked(store.getState().queryBar)).to.equal(
      false
    );
  });

  it('keeps an empty active filter as a draft when the last condition is switched off', async function () {
    store.dispatch({ type: QueryBarActions.EnableConditions, enabled: true });
    await store.dispatch(changeField('filter', '{ count: { $gt: 4 } }'));
    const state = store.getState().queryBar;
    const ranges = readConditions(state);
    if (!ranges) throw new Error('Expected a separable condition');
    await store.dispatch(toggleCondition(0, state.fields.filter, ranges));
    expect(store.getState().queryBar.fields.filter.string).to.equal('{}');
    expect(store.getState().queryBar.lastAppliedQuery.query.crud).to.be
      .undefined;
    store.dispatch(finishConditions(false));
    await store.dispatch(changeField('filter', '{ count: 10 }'));
    expect(store.getState().queryBar.fields.filter.value).to.deep.equal({
      count: 10,
    });
    expect(isConditionBulkWriteBlocked(store.getState().queryBar)).to.equal(
      true
    );
  });

  it('keeps diagnostics bound to the validated draft across edits and reset', async function () {
    const invalid = store.dispatch(changeField('filter', '{ city: }'));
    const valid = store.dispatch(changeField('filter', '{ city: 1 }'));
    await Promise.all([invalid, valid]);
    expect(store.getState().queryBar.filterDiagnostic).to.be.undefined;

    await store.dispatch(changeField('filter', '{ city: }'));
    expect(store.getState().queryBar.filterDiagnostic).to.deep.equal({
      code: 'invalid-filter',
    });
    expect(await store.dispatch(applyQuery('crud'))).to.equal(false);

    const alsoInvalid = store.dispatch(changeField('filter', '{ city: '));
    store.dispatch(resetQuery('crud'));
    await alsoInvalid;
    expect(store.getState().queryBar.filterDiagnostic).to.be.undefined;
  });

  it('applies date bounds only for ObjectId fields and leaves editor text intact', async function () {
    loadedDocuments = [{ _id: new ObjectId() }];
    const text = "{ _id: { $gt: ISODate('2025-12-01T05:30:00+05:30') } }";
    await store.dispatch(changeField('filter', text));
    const applied = await store.dispatch(applyQuery('crud'));
    expect(applied && applied.filter).to.deep.equal({
      _id: { $gte: new ObjectId('692cda810000000000000000') },
    });
    expect(store.getState().queryBar.fields.filter.string).to.equal(text);

    loadedDocuments.push({ _id: 'text' });
    await store.dispatch(changeField('filter', text + ' '));
    const mixed = await store.dispatch(applyQuery('crud'));
    expect(mixed && mixed.filter).to.deep.equal({
      _id: { $gt: new Date('2025-12-01T00:00:00Z') },
    });
  });

  it('applies an unconverted filter after Undo until the text changes', async function () {
    const id = new ObjectId('692cda800000000000000000');
    const text = `{ _id: "${id.toHexString()}" }`;
    loadedDocuments = [{ _id: id }];
    await store.dispatch(changeField('filter', text));
    const converted = await store.dispatch(applyQuery('crud'));
    expect(converted && converted.filter).to.deep.equal({
      _id: { $in: [id.toHexString(), id] },
    });

    const undone = await store.dispatch(applyQuery('crud', true));
    expect(undone && undone.filter).to.deep.equal({ _id: id.toHexString() });
    const appliedAgain = await store.dispatch(applyQuery('crud'));
    expect(appliedAgain && appliedAgain.filter).to.deep.equal({
      _id: id.toHexString(),
    });
    expect(store.getState().queryBar.fields.filter.string).to.equal(text);

    await store.dispatch(changeField('filter', text + ' '));
    const edited = await store.dispatch(applyQuery('crud'));
    expect(edited && edited.filter).to.deep.equal({
      _id: { $in: [id.toHexString(), id] },
    });
  });

  it('keeps the filter and conversion from Find when the loaded field changes', async function () {
    const registry = new AppRegistry();
    const emit = Sinon.spy(registry, 'emit');
    const id = new ObjectId('692cda800000000000000000');
    let loaded = [{ _id: id }];
    services.localAppRegistry = registry;
    services.getLoadedDocuments = () => loaded;
    const text = `{ _id: { $gt: "${id.toHexString()}" } }`;
    await store.dispatch(changeField('filter', text));
    await store.dispatch(applyQuery('crud'));
    loaded = [];
    const repeated = await store.dispatch(applyQuery('crud'));
    expect(repeated && repeated.filter).to.deep.equal({ _id: { $gt: id } });
    store.dispatch(explainQuery());
    expect(emit.lastCall.args[1])
      .to.have.nested.property('query.filter._id')
      .that.deep.equals({ $gt: id });
    store.dispatch(openExportToLanguage());
    expect(emit.lastCall.args[1])
      .to.have.property('filter')
      .that.includes(`ObjectId('${id.toHexString()}')`);
    expect(
      store.getState().queryBar.appliedFilter?.convertedText
    ).to.deep.equal(['_id']);

    await store.dispatch(changeField('filter', text + ' '));
    store.dispatch(explainQuery());
    expect(emit.lastCall.args[1])
      .to.have.nested.property('query.filter._id')
      .that.deep.equals({ $gt: id.toHexString() });
    store.dispatch(openExportToLanguage());
    expect(emit.lastCall.args[1]).to.have.property('filter', text + ' ');
  });

  it('sends the filter of the last Find to another connection, without update and hint', async function () {
    const id = new ObjectId();
    const emit = Sinon.spy();
    services.localAppRegistry = { emit } as any;
    loadedDocuments = [{ _id: id }];
    const text = `{ _id: '${id.toHexString()}', n: Long('9007199254740993'), d: Double('1'), at: ISODate('2025-12-01') }`;
    await store.dispatch(changeField('filter', text));
    await store.dispatch(changeField('hint', '{ n: 1 }'));
    await store.dispatch(changeField('limit', '20'));
    store.dispatch(openQueryElsewhere());
    const [event, draft] = emit.lastCall.args;
    expect(event).to.equal('open-query-elsewhere');
    expect(draft.query.filter._id).to.equal(id.toHexString());
    expect(draft.query.filter.n).to.have.property('_bsontype', 'Long');
    expect(draft.query.filter.n.toString()).to.equal('9007199254740993');
    expect(draft.query.filter.d).to.have.property('_bsontype', 'Double');
    expect(draft.query.filter.at).to.be.instanceOf(Date);
    expect(draft.query).to.have.property('limit', 20);
    expect(draft.query).to.not.have.any.keys('hint', 'update', 'maxTimeMS');
    expect(draft.droppedHint).to.equal(true);

    const applied = await store.dispatch(applyQuery('crud'));
    await store.dispatch(changeField('hint', ''));
    await store.dispatch(changeField('maxTimeMS', '5000'));
    store.dispatch(openQueryElsewhere());
    const [, sent] = emit.lastCall.args;
    expect(sent.query.filter).to.equal(applied && applied.filter);
    expect(sent.query.maxTimeMS).to.equal(5000);
    expect(sent.droppedHint).to.equal(false);

    emit.resetHistory();
    await store.dispatch(changeField('filter', '{ broken'));
    store.dispatch(openQueryElsewhere());
    expect(emit).to.not.have.been.called;
  });

  it('uses all documents in this tab to decide range and date conversions', async function () {
    const id = new ObjectId('692cda800000000000000000');
    const docs = [{ _id: id }, { _id: 'text' }, { noId: true }];
    services.getLoadedDocuments = () => docs;
    for (let repeat = 0; repeat < 2; repeat++) {
      docs.reverse();
      await store.dispatch(
        changeField(
          'filter',
          `{ _id: { $gte: ISODate('2025-12-01'), $lt: '${id.toHexString()}' } }${' '.repeat(repeat)}`
        )
      );
      const result = await store.dispatch(applyQuery('crud'));
      expect(result && result.filter).to.deep.equal({
        _id: { $gte: new Date('2025-12-01'), $lt: id.toHexString() },
      });
    }
  });

  it('converts _id dates without loaded documents when only ObjectIds were seen', async function () {
    const filter = `{ _id: { $gte: ISODate('2025-12-01') } }`;
    const asId = { _id: { $gte: new ObjectId('692cda800000000000000000') } };
    const asDate = { _id: { $gte: new Date('2025-12-01') } };
    let type: string | string[] | undefined;
    services.fieldStore = {
      getSchemaFieldsForNamespace: () =>
        type
          ? { _id: { name: '_id', path: ['_id'], count: 1, type } }
          : undefined,
    };
    const id = new ObjectId();
    for (const [known, documents, expected] of [
      [undefined, [], asDate],
      ['ObjectId', [], asId],
      ['ObjectId', [{ name: 'without _id' }], asId],
      [['ObjectId', 'Undefined'], [], asId],
      [['ObjectId', 'String'], [], asDate],
      [['ObjectId', 'String'], [{ _id: id }], asDate],
      [undefined, [{ _id: id }], asId],
    ] as const) {
      type = known && (typeof known === 'string' ? known : [...known]);
      loadedDocuments = [...documents];
      await store.dispatch(changeField('filter', '{}'));
      await store.dispatch(changeField('filter', filter));
      const result = await store.dispatch(applyQuery('crud'));
      expect(
        result && result.filter,
        JSON.stringify([known, documents])
      ).to.deep.equal(expected);
    }
  });

  it('exports valid ObjectIds for dates also before Find', async function () {
    const emit = Sinon.spy();
    services.localAppRegistry = { emit } as any;
    await store.dispatch(
      changeField('filter', `{ _id: { $gt: ObjectId('2025-12-01') } }`)
    );
    store.dispatch(openExportToLanguage());
    expect(emit.lastCall.args[1].filter).to.equal(
      `{ _id: { $gt: ObjectId('692cda800000000000000000') } }`
    );
  });

  it('remembers once that a query was too large for the history', async function () {
    services.recentQueryStorage = {
      saveQuery: () => Promise.reject(new QueryTooLargeError()),
    } as any;
    await store.dispatch(changeField('filter', '{ a: 1 }'));
    await store.dispatch(applyQuery('crud'));
    await waitFor(
      () => expect(store.getState().queryBar.queryTooLargeToKeep).to.be.true
    );
    store.dispatch(dismissQueryTooLarge());
    expect(store.getState().queryBar.queryTooLargeToKeep).to.be.false;
  });

  it('keeps a query with undefined apart from the one without it', async function () {
    const saveQuery = Sinon.stub().resolves();
    const recent = { _id: '1', _ns: '', _lastExecuted: new Date() };
    services.recentQueryStorage = {
      saveQuery,
      loadAll: () => Promise.resolve([{ ...recent, filter: { a: {} } }]),
    } as any;
    await store.dispatch(fetchRecents());
    await store.dispatch(changeField('filter', '{ a: { $eq: undefined } }'));
    await store.dispatch(applyQuery('crud'));
    await waitFor(() => expect(saveQuery).to.have.been.calledOnce);
  });

  it('uses the BSON type at the explicit array position for a range', async function () {
    const id = new ObjectId('692cda800000000000000000');
    services.getLoadedDocuments = () => [
      { refs: [id, 'text at a different position'] },
    ];
    await store.dispatch(
      changeField('filter', `{ 'refs.0': { $gt: '${id.toHexString()}' } }`)
    );
    const query = await store.dispatch(applyQuery('crud'));
    expect(query && query.filter).to.deep.equal({ 'refs.0': { $gt: id } });
  });

  it('runs saved filters exactly until the filter is edited', async function () {
    const id = '692cda800000000000000000';
    const filter = { _id: id };
    for (const load of [
      () => store.dispatch(applyFromHistory({ filter })),
      () =>
        store.dispatch(
          applyFromHistory({ filter, update: { $set: { active: true } } })
        ),
      () => store.dispatch(setQuery({ filter })),
    ]) {
      await load();
      const result = await store.dispatch(applyQuery('crud'));
      expect(result && result.filter).to.deep.equal(filter);
    }
    await store.dispatch(changeField('sort', '{ name: 1 }'));
    const same = await store.dispatch(applyQuery('crud'));
    expect(same && same.filter).to.deep.equal(filter);
    await store.dispatch(changeField('filter', `{ _id: '${id}' } `));
    const edited = await store.dispatch(applyQuery('crud'));
    expect(edited && edited.filter).to.deep.equal({
      _id: { $in: [id, new ObjectId(id)] },
    });
  });

  it('uses the saved update filter even when selected from another query option', async function () {
    const filter = { _id: '692cda800000000000000000' };
    await store.dispatch(changeField('filter', '{ other: true }'));
    await store.dispatch(applyQuery('crud'));
    await store.dispatch(
      applyFromHistory({ filter, update: { $set: { active: true } } }, [
        'filter',
      ])
    );
    expect(
      store.getState().queryBar.lastAppliedQuery.query.crud?.filter
    ).to.deep.equal(filter);
    expect(store.getState().queryBar.fields.filter.value).to.deep.equal(filter);
  });

  describe('changeField', function () {
    it('does not apply a filter diagnosed with an unsafe integer before parsing finishes', async function () {
      const changing = store.dispatch(
        changeField('filter', '{ value: 9007199254740992 }')
      );
      store.dispatch(unsafeIntegerReceived('filter'));
      await changing;

      expect(store.getState().queryBar.fields.filter.valid).to.equal(false);
      expect(await store.dispatch(applyQuery('test'))).to.equal(false);
    });

    it('allows applying a safe edit after an unsafe integer diagnostic during parsing', async function () {
      const changing = store.dispatch(
        changeField('filter', '{ value: 9007199254740992 }')
      );
      store.dispatch(unsafeIntegerReceived('filter'));
      await changing;
      await store.dispatch(changeField('filter', '{ value: 1 }'));

      expect(await store.dispatch(applyQuery('test'))).to.deep.equal({
        ...DEFAULT_QUERY_VALUES,
        filter: { value: 1 },
      });
    });

    it('keeps an unsafe integer diagnostic when unchanged text is validated again', async function () {
      const text = '{ value: 9007199254740992 }';
      const changing = store.dispatch(changeField('filter', text));
      store.dispatch(unsafeIntegerReceived('filter'));
      await changing;
      await store.dispatch(changeField('filter', text));

      expect(store.getState().queryBar.fields.filter.valid).to.equal(false);
      expect(await store.dispatch(applyQuery('test'))).to.equal(false);
    });

    const specs: [QueryProperty, string, unknown, boolean][] = [
      ['filter', '{ foo: true }', { foo: true }, true],
      ['filter', '{ bar', DEFAULT_QUERY_VALUES['filter'], false],

      ['project', '{ bla: 1}', { bla: 1 }, true],
      ['project', '{ meow:', DEFAULT_QUERY_VALUES['project'], false],

      ['sort', '[["foo", 1]]', [['foo', 1]], true],
      ['sort', '[[', DEFAULT_QUERY_VALUES['sort'], false],

      ['skip', '10', 10, true],
      ['skip', '-10', DEFAULT_QUERY_VALUES['skip'], false],

      ['limit', '1000', 1000, true],
      ['limit', '-1000', DEFAULT_QUERY_VALUES['limit'], false],

      ['collation', '{ locale: "simple" }', { locale: 'simple' }, true],

      ['maxTimeMS', '1', 1, true],
      ['maxTimeMS', '-1', DEFAULT_QUERY_VALUES['maxTimeMS'], false],

      ['hint', '"hintPineappleIndex"', 'hintPineappleIndex', true],
      ['hint', '{ pineapple: 1 }', { pineapple: 1 }, true],
      ['hint', 'pineapple', DEFAULT_QUERY_VALUES['hint'], false],
      ['hint', '1', DEFAULT_QUERY_VALUES['hint'], false],
      ['hint', '-1', DEFAULT_QUERY_VALUES['hint'], false],
    ];

    specs.forEach(([field, str, expectedValue, expectedValid]) => {
      const spec = `should update field "${field}" to a ${
        expectedValid ? 'valid' : 'invalid'
      } value`;

      it(spec, async function () {
        function getField() {
          return store.getState().queryBar.fields[field];
        }
        expect(getField()).to.have.property('string', '');
        expect(getField()).to.have.property(
          'value',
          DEFAULT_QUERY_VALUES[field]
        );
        expect(getField()).to.have.property('valid', true);
        await store.dispatch(changeField(field, str));
        expect(getField()).to.have.property('string', str);
        expect(getField()).to.have.property('value').deep.eq(expectedValue);
        expect(getField()).to.have.property('valid', expectedValid);
      });
    });

    it('shows the new text before validation finishes', function () {
      void store.dispatch(changeField('filter', '{ foo: 1 }'));

      expect(store.getState().queryBar.fields.filter.string).to.equal(
        '{ foo: 1 }'
      );
    });

    it('keeps the latest text when an older validation finishes last', async function () {
      const typing = store.dispatch(changeField('filter', '{ foo: 1 }'));
      const clearing = store.dispatch(changeField('filter', ''));
      // Finish the clearing first, so the older filter's result arrives last
      await clearing;
      await typing;

      expect(store.getState().queryBar.fields.filter).to.deep.equal({
        string: '',
        value: DEFAULT_QUERY_VALUES.filter,
        valid: true,
      });
    });
  });

  describe('setQuery', function () {
    it('should set field properties from valid query options', async function () {
      await store.dispatch(
        setQuery({
          filter: { _id: '123' },
          project: { _id: 1 },
          sort: { _id: -1 },
          skip: -10,
          limit: -100,
          collation: { lang: 'en' },
          maxTimeMS: -1000,
        })
      );

      function getField(field: QueryProperty) {
        return store.getState().queryBar.fields[field];
      }

      expect(getField('filter'))
        .to.have.property('value')
        .deep.eq({ _id: '123' });
      expect(getField('filter')).to.have.property('string', '{ _id: "123" }');
      expect(getField('filter')).to.have.property('valid', true);

      expect(getField('project')).to.have.property('value').deep.eq({ _id: 1 });
      expect(getField('project')).to.have.property('string', '{ _id: 1 }');
      expect(getField('project')).to.have.property('valid', true);

      expect(getField('sort')).to.have.property('value').deep.eq({ _id: -1 });
      expect(getField('sort')).to.have.property('string', '{ _id: -1 }');
      expect(getField('sort')).to.have.property('valid', true);

      expect(getField('skip')).to.have.property(
        'value',
        DEFAULT_QUERY_VALUES['skip']
      );
      expect(getField('limit')).to.have.property(
        'value',
        DEFAULT_QUERY_VALUES['limit']
      );
      expect(getField('collation'))
        .to.have.property('value')
        .deep.eq({ lang: 'en' });
      expect(getField('collation')).to.have.property(
        'string',
        '{ lang: "en" }'
      );
      expect(getField('maxTimeMS')).to.have.property(
        'value',
        DEFAULT_QUERY_VALUES['maxTimeMS']
      );
    });
  });

  describe('applyFilterChange', function () {
    it('keeps both changes when applied in quick succession', async function () {
      await Promise.all([
        store.dispatch(
          applyFilterChange({
            type: 'setValue',
            payload: { field: 'a', value: 1 },
          })
        ),
        store.dispatch(
          applyFilterChange({
            type: 'setValue',
            payload: { field: 'b', value: 2 },
          })
        ),
      ]);

      const { filter } = store.getState().queryBar.fields;
      expect(filter.value).to.deep.eq({ a: 1, b: 2 });
      expect(filter.string).to.eq('{ a: 1, b: 2 }');
      expect(store.getState().queryBar.pendingParseFieldRequestIds).to.deep.eq(
        {}
      );
    });

    it('does not allow applying until the filter text is updated', async function () {
      const changing = store.dispatch(
        applyFilterChange({
          type: 'setValue',
          payload: { field: 'a', value: 1 },
        })
      );
      const appliedQuery = await store.dispatch(applyQuery('test') as any);
      await changing;

      expect(appliedQuery).to.eq(false);
    });

    it('keeps the filter invalid while its text is still invalid', async function () {
      await store.dispatch(changeField('filter', '{ a:'));
      const changing = store.dispatch(
        applyFilterChange({
          type: 'setValue',
          payload: { field: 'b', value: 1 },
        })
      );

      expect(store.getState().queryBar.fields.filter.valid).to.be.false;
      await changing;
    });

    it('keeps a filter text edit that is still being validated', async function () {
      const typing = store.dispatch(changeField('filter', '{ a: 1 }'));
      const changing = store.dispatch(
        applyFilterChange({
          type: 'setValue',
          payload: { field: 'b', value: 2 },
        })
      );
      await Promise.all([typing, changing]);

      expect(store.getState().queryBar.fields.filter).to.deep.eq({
        string: '{ a: 1 }',
        value: { a: 1 },
        valid: true,
      });
    });

    it('keeps a query filter that is still being parsed', async function () {
      const setting = store.dispatch(setQuery({ filter: { a: 1 } }));
      const changing = store.dispatch(
        applyFilterChange({
          type: 'setValue',
          payload: { field: 'b', value: 2 },
        })
      );
      await Promise.all([setting, changing]);

      expect(store.getState().queryBar.fields.filter.value).to.deep.eq({
        a: 1,
      });
    });

    it('builds on a filter text edit once it is validated', async function () {
      await store.dispatch(changeField('filter', '{ a: 1 }'));
      await store.dispatch(
        applyFilterChange({
          type: 'setValue',
          payload: { field: 'b', value: 2 },
        })
      );

      expect(store.getState().queryBar.fields.filter.value).to.deep.eq({
        a: 1,
        b: 2,
      });
    });
  });

  describe('setQuery races', function () {
    it('keeps a field edited while the query is parsed', async function () {
      const setting = store.dispatch(setQuery({ filter: { a: 1 }, limit: 5 }));
      await store.dispatch(changeField('filter', '{ b: 1 }'));
      await setting;

      expect(store.getState().queryBar.fields.filter.value).to.deep.eq({
        b: 1,
      });
      expect(store.getState().queryBar.fields.limit.value).to.eq(5);
    });

    it('keeps an edit that finishes validating before the query is parsed', async function () {
      const setting = store.dispatch(setQuery({ filter: { a: 1 } }));
      store.dispatch({
        type: QueryBarActions.ChangeFieldText,
        name: 'filter',
        string: '{ b: 1 }',
        requestId: 'edit',
      });
      store.dispatch({
        type: QueryBarActions.ChangeField,
        name: 'filter',
        requestId: 'edit',
        value: { string: '{ b: 1 }', valid: true, value: { b: 1 } },
      });
      await setting;

      expect(store.getState().queryBar.fields.filter.value).to.deep.eq({
        b: 1,
      });
    });

    it('keeps a reset made while the query is parsed', async function () {
      await store.dispatch(setQuery({ filter: { a: 1 } }));
      const setting = store.dispatch(setQuery({ filter: { b: 1 } }));
      store.dispatch(resetQuery('test'));
      await setting;

      expect(store.getState().queryBar.fields.filter.string).to.eq('');
    });

    it('applies the latest of two queries', async function () {
      const first = store.dispatch(setQuery({ filter: { a: 1 } }));
      const second = store.dispatch(setQuery({ filter: { b: 1 } }));
      await Promise.all([first, second]);

      expect(store.getState().queryBar.fields.filter.value).to.deep.eq({
        b: 1,
      });
      expect(store.getState().queryBar.pendingParseFieldRequestIds).to.deep.eq(
        {}
      );
    });

    it('does not apply a query diagnosed with an unsafe integer before parsing finishes', async function () {
      const query = { filter: { value: 9007199254740992 } };
      // Like plugin activation, the text is shown before it is validated
      const { filter } = await mapQueryToFormFields(
        preferences.getPreferences(),
        query
      );
      const fields = getDefaultFormFields();
      fields.filter.string = filter.string;
      store = createStore({ fields }, {
        preferences,
        logger: createNoopLogger(),
        track: createNoopTrack(),
      } as QueryBarExtraArgs);
      const setting = store.dispatch(setQuery(query));
      store.dispatch(unsafeIntegerReceived('filter'));
      await setting;

      expect(store.getState().queryBar.fields.filter.valid).to.equal(false);
      expect(await store.dispatch(applyQuery('test'))).to.equal(false);
    });

    it('does not allow applying while the query is parsed', async function () {
      const setting = store.dispatch(setQuery({ filter: { a: 1 } }));
      const appliedQuery = await store.dispatch(applyQuery('test') as any);
      await setting;

      expect(appliedQuery).to.eq(false);
    });
  });

  describe('applyFromHistory races', function () {
    it('keeps a field edited while the history query is parsed', async function () {
      const applying = store.dispatch(
        applyFromHistory({ filter: { a: 1 }, limit: 5 })
      );
      const changing = store.dispatch(changeField('filter', '{ b: 1 }'));
      await applying;
      await changing;

      const { fields, pendingParseFieldRequestIds } = store.getState().queryBar;
      expect(fields.filter.value).to.deep.eq({ b: 1 });
      expect(fields.limit.string).to.eq('');
      expect(pendingParseFieldRequestIds).to.deep.eq({});
    });

    it('applies the selection and keeps a retained field edit that is still being validated', async function () {
      const typing = store.dispatch(changeField('filter', '{ a: 1 }'));
      const selecting = store.dispatch(
        applyFromHistory({ sort: { b: 1 } }, ['filter'])
      );
      await Promise.all([typing, selecting]);

      const { fields, pendingParseFieldRequestIds } = store.getState().queryBar;
      expect(fields.filter).to.deep.eq({
        string: '{ a: 1 }',
        value: { a: 1 },
        valid: true,
      });
      expect(fields.sort.value).to.deep.eq({ b: 1 });
      expect(pendingParseFieldRequestIds).to.deep.eq({});
    });

    it('applies the selection when the retained field finishes validating first', async function () {
      store.dispatch({
        type: QueryBarActions.ChangeFieldText,
        name: 'filter',
        string: '{ a: 1 }',
        requestId: 'edit',
      });
      const selecting = store.dispatch(
        applyFromHistory({ sort: { b: 1 } }, ['filter'])
      );
      store.dispatch({
        type: QueryBarActions.ChangeField,
        name: 'filter',
        requestId: 'edit',
        value: { string: '{ a: 1 }', valid: true, value: { a: 1 } },
      });
      await selecting;

      const { fields, pendingParseFieldRequestIds } = store.getState().queryBar;
      expect(fields.filter.value).to.deep.eq({ a: 1 });
      expect(fields.sort.value).to.deep.eq({ b: 1 });
      expect(pendingParseFieldRequestIds).to.deep.eq({});
    });

    it('applies a history query once the retained field is validated', async function () {
      await store.dispatch(changeField('filter', '{ a: 1 }'));
      await store.dispatch(applyFromHistory({ sort: { b: 1 } }, ['filter']));

      const { fields } = store.getState().queryBar;
      expect(fields.filter.value).to.deep.eq({ a: 1 });
      expect(fields.sort.value).to.deep.eq({ b: 1 });
    });

    it('applies a history query while a field that is not retained is validated', async function () {
      const typing = store.dispatch(changeField('project', '{ c: 1 }'));
      const selecting = store.dispatch(
        applyFromHistory({ sort: { b: 1 } }, ['filter'])
      );
      await Promise.all([typing, selecting]);

      expect(store.getState().queryBar.fields.sort.value).to.deep.eq({
        b: 1,
      });
    });

    it('does not open the bulk update modal after a newer edit', async function () {
      const localAppRegistry = {
        on: Sinon.spy(),
        emit: Sinon.spy(),
      } as unknown as AppRegistry;
      const store = createStore({}, {
        preferences,
        localAppRegistry,
      } as unknown as QueryBarExtraArgs);

      const applying = store.dispatch(
        applyFromHistory({ filter: { a: 1 }, update: { $set: { a: 2 } } })
      );
      const changing = store.dispatch(changeField('filter', '{ b: 1 }'));
      await applying;
      await changing;

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(localAppRegistry.emit).to.not.have.been.calledWith(
        'favorites-open-bulk-update-favorite'
      );
    });
  });

  describe('applyQuery', function () {
    it('should "apply" query if query is valid', async function () {
      await store.dispatch(setQuery({ filter: { _id: '123' }, limit: 10 }));
      const appliedQuery = await store.dispatch(applyQuery('test') as any);
      expect(appliedQuery).to.deep.eq({
        ...DEFAULT_QUERY_VALUES,
        filter: { _id: '123' },
        limit: 10,
      });
      expect(store.getState().queryBar)
        .to.have.nested.property('lastAppliedQuery.query.test')
        .deep.eq(appliedQuery);
    });

    it('should not "apply" query if query is invalid', async function () {
      await store.dispatch(changeField('filter', '{ _id'));
      const appliedQuery = await store.dispatch(applyQuery('test') as any);
      expect(appliedQuery).to.eq(false);
      expect(store.getState().queryBar).to.not.have.nested.property(
        'lastAppliedQuery.query.test'
      );
    });

    it('should not "apply" query while a field is being validated', async function () {
      const changing = store.dispatch(changeField('filter', '{ foo: 1 }'));
      const appliedQuery = await store.dispatch(applyQuery('test') as any);
      await changing;

      expect(appliedQuery).to.eq(false);
      expect(store.getState().queryBar).to.not.have.nested.property(
        'lastAppliedQuery.query.test'
      );
    });

    it('should not "apply" query if fields change during validation', async function () {
      await store.dispatch(setQuery({ filter: { a: 1 } }));
      const applying = store.dispatch(applyQuery('test') as any);
      const changing = store.dispatch(changeField('filter', '{ b: 1 }'));
      const appliedQuery = await applying;
      await changing;

      expect(appliedQuery).to.eq(false);
      expect(store.getState().queryBar).to.not.have.nested.property(
        'lastAppliedQuery.query.test'
      );
    });

    it('should not "apply" query if a history query is selected during validation', async function () {
      await store.dispatch(setQuery({ filter: { a: 1 } }));
      const applying = store.dispatch(applyQuery('test') as any);
      const selecting = store.dispatch(applyFromHistory({ filter: { b: 1 } }));
      const appliedQuery = await applying;
      await selecting;

      expect(appliedQuery).to.eq(false);
      expect(store.getState().queryBar).to.not.have.nested.property(
        'lastAppliedQuery.query.test'
      );
      expect(store.getState().queryBar.fields.filter.value).to.deep.eq({
        b: 1,
      });
    });

    it('should not "apply" query if a query is set during validation', async function () {
      await store.dispatch(setQuery({ filter: { a: 1 } }));
      const applying = store.dispatch(applyQuery('test') as any);
      const setting = store.dispatch(setQuery({ filter: { b: 1 } }));
      const appliedQuery = await applying;
      await setting;

      expect(appliedQuery).to.eq(false);
      expect(store.getState().queryBar).to.not.have.nested.property(
        'lastAppliedQuery.query.test'
      );
      expect(store.getState().queryBar.fields.filter.value).to.deep.eq({
        b: 1,
      });
    });

    it('should not re-save favorite query in recents', async function () {
      const updateAttributesStub = Sinon.stub();
      const saveQueriesStub = Sinon.stub().resolves();
      const loadAllStub = Sinon.stub().resolves([
        { filter: { _id: '123' }, limit: 10 },
      ]);
      const favoriteQueriesStorage = {
        updateAttributes: updateAttributesStub,
        loadAll: loadAllStub,
      };
      const recentQueriesStorage = {
        saveQuery: saveQueriesStub,
      };
      preferences = await createSandboxFromDefaultPreferences();
      const store = createStore({}, {
        preferences,
        logger: createNoopLogger(),
        track: createNoopTrack(),
        favoriteQueryStorage: favoriteQueriesStorage,
        recentQueryStorage: recentQueriesStorage,
      } as any);

      const queryAction = setQuery({ filter: { _id: '123' }, limit: 10 });
      await store.dispatch(queryAction);
      await store.dispatch(applyQuery('test'));
      await waitFor(() => {
        expect(saveQueriesStub.calledOnce).to.be.true;
      });
      await store.dispatch(
        saveRecentAsFavorite(saveQueriesStub.firstCall.firstArg, 'favorite')
      );
      await waitFor(() => {
        expect(loadAllStub.called).to.be.true;
      });
      const appliedQuery = await store.dispatch(applyQuery('test'));

      expect(appliedQuery).to.deep.eq({
        ...DEFAULT_QUERY_VALUES,
        filter: { _id: '123' },
        limit: 10,
      });
      expect(store.getState().queryBar)
        .to.have.nested.property('lastAppliedQuery.query.test')
        .deep.eq(appliedQuery);

      // updateAttributes is called in saveRecentAsFavorite and updateFavoriteQuery
      expect(updateAttributesStub).to.have.been.calledOnce;
      expect(saveQueriesStub).not.to.have.been.calledTwice;
    });
  });

  describe('resetQuery', function () {
    for (const change of ['changeField', 'setQuery'] as const) {
      it(`should preserve a newer ${change} dispatched immediately after reset`, async function () {
        await store.dispatch(setQuery({ skip: 1 }));

        store.dispatch(resetQuery('test'));
        const changing =
          change === 'changeField'
            ? store.dispatch(changeField('skip', '2'))
            : store.dispatch(setQuery({ skip: 2 }));
        await changing;

        const appliedQuery = await store.dispatch(applyQuery('test'));
        expect(appliedQuery).to.deep.eq({ ...DEFAULT_QUERY_VALUES, skip: 2 });
      });
    }

    it('should reset query form if last applied query is different from the default query', async function () {
      const query = { filter: { _id: 1 } };
      await store.dispatch(setQuery(query));
      await store.dispatch(applyQuery('test'));
      expect(store.getState().queryBar)
        .to.have.nested.property('lastAppliedQuery.query.test')
        .deep.eq({
          ...DEFAULT_QUERY_VALUES,
          ...query,
        });
      const wasReset = store.dispatch(resetQuery('test'));
      expect(wasReset).to.deep.eq(DEFAULT_QUERY_VALUES);
      expect(store.getState().queryBar).to.have.nested.property(
        'lastAppliedQuery.query.test',
        null
      );
    });

    it('should not reset query if last applied query is default query', async function () {
      // Resetting without applying at all first
      let wasReset = store.dispatch(resetQuery('test'));
      expect(store.getState().queryBar).to.not.have.nested.property(
        'lastAppliedQuery.query.test'
      );
      expect(wasReset).to.eq(false);
      // Now apply default query and try to reset again
      await store.dispatch(applyQuery('test'));
      wasReset = store.dispatch(resetQuery('test'));
      expect(wasReset).to.eq(false);
      expect(store.getState().queryBar)
        .to.have.nested.property('lastAppliedQuery.query.test')
        .deep.eq({
          ...DEFAULT_QUERY_VALUES,
        });
    });
  });

  describe('applyFromHistory', function () {
    it('should reset query to whatever was passed in the action', async function () {
      const newQuery = {
        filter: { _id: 2 },
        sort: { _id: -1 },
      };

      await store.dispatch(applyFromHistory(newQuery));

      expect(store.getState().queryBar)
        .to.have.nested.property('fields.filter.value')
        .deep.eq(newQuery.filter);
      expect(store.getState().queryBar).to.have.nested.property(
        'fields.filter.string',
        '{ _id: 2 }'
      );

      expect(store.getState().queryBar)
        .to.have.nested.property('fields.sort.value')
        .deep.eq(newQuery.sort);
      expect(store.getState().queryBar).to.have.nested.property(
        'fields.sort.string',
        '{ _id: -1 }'
      );
    });

    it('should not touch the last applied query for a non-update query', async function () {
      await store.dispatch(applyFromHistory({ filter: { _id: 2 } }));

      expect(store.getState().queryBar.lastAppliedQuery).to.deep.eq({
        source: null,
        query: {},
      });
    });

    it('should record the query as the last applied crud query for an update query', async function () {
      await store.dispatch(
        applyFromHistory({ filter: { _id: 2 }, update: { $set: { a: 1 } } })
      );

      expect(store.getState().queryBar.lastAppliedQuery.source).to.eq('crud');
      expect(store.getState().queryBar.lastAppliedQuery.query.crud)
        .to.have.property('filter')
        .deep.eq({ _id: 2 });
    });

    it('should auto expand when the query contains extra options', async function () {
      const queryNoExtraOptions = {
        filter: { _id: 2 },
      };
      await store.dispatch(applyFromHistory(queryNoExtraOptions));
      expect(store.getState().queryBar.expanded).to.be.false;

      const queryWithExtraOptions = {
        filter: { _id: 2 },
        sort: { _id: -1 },
      };
      await store.dispatch(applyFromHistory(queryWithExtraOptions));
      expect(store.getState().queryBar.expanded).to.be.true;
    });
  });

  describe('isReadonlyConnection', function () {
    it('should refresh the readonly status when requested', function () {
      store.dispatch({
        type: QueryBarActions.ChangeReadonlyConnectionStatus,
        readonly: true,
      });

      expect(store.getState().queryBar.isReadonlyConnection).to.be.true;
    });
  });

  describe('explainQuery', function () {
    it('should call localAppStorage with a correct query', async function () {
      const localAppRegistry = {
        on: Sinon.spy(),
        emit: Sinon.spy(),
      } as unknown as AppRegistry;
      const store = createStore(
        {
          fields: await mapQueryToFormFields(
            { maxTimeMS: undefined },
            {
              ...DEFAULT_FIELD_VALUES,
              filter: { _id: { $exists: true } },
              project: { _id: 1 },
              limit: 10,
            }
          ),
        },
        { localAppRegistry } as any
      );
      store.dispatch(explainQuery());
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(localAppRegistry.emit).to.have.been.calledOnceWith(
        'open-explain-plan-modal',
        {
          query: {
            filter: { _id: { $exists: true } },
            collation: null,
            sort: null,
            hint: null,
            skip: 0,
            limit: 10,
            maxTimeMS: 60000,
            projection: { _id: 1 },
          },
        }
      );
    });
  });

  describe('isInterpretLoading', function () {
    it('sets isInterpretLoading to true on InterpretStarted action', function () {
      store.dispatch({ type: QueryBarActions.InterpretStarted });
      expect(store.getState().queryBar.isInterpretLoading).to.be.true;
    });

    it('sets isInterpretLoading to false on InterpretFinished action', function () {
      store.dispatch({ type: QueryBarActions.InterpretStarted });
      store.dispatch({ type: QueryBarActions.InterpretFinished });
      expect(store.getState().queryBar.isInterpretLoading).to.be.false;
    });
  });
});
