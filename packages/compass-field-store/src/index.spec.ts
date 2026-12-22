import { expect } from 'chai';
import {
  createPluginTestHelpers,
  cleanup,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { useFieldStoreService } from './stores/field-store-service';
import FieldStorePlugin, { useAutocompleteFields } from './';

describe('useAutocompleteFields', function () {
  afterEach(cleanup);

  const { renderHookWithActiveConnection } =
    createPluginTestHelpers(FieldStorePlugin);

  it('returns empty list when namespace schema is not available', async function () {
    const { result } = await renderHookWithActiveConnection(() =>
      useAutocompleteFields('foo.bar')
    );

    expect(result.current).to.deep.eq([]);
  });

  it('updates when fields are added', async function () {
    const { result } = await renderHookWithActiveConnection(() => {
      const autoCompleteFields = useAutocompleteFields('foo.bar');
      const fieldStoreService = useFieldStoreService();
      return {
        getAutoCompleteFields() {
          return autoCompleteFields;
        },
        getFieldStoreService() {
          return fieldStoreService;
        },
      };
    });

    await result.current
      .getFieldStoreService()
      .updateFieldsFromDocuments('foo.bar', [
        { foo: 1 },
        { bar: false },
        { buz: 'str' },
      ]);

    await waitFor(() => {
      expect(result.current.getAutoCompleteFields()).have.lengthOf(3);
    });

    expect(result.current.getAutoCompleteFields()).to.deep.eq([
      {
        name: 'bar',
        value: 'bar',
        score: 1,
        meta: 'field',
        version: '0.0.0',
        description: 'Boolean | Undefined',
      },
      {
        name: 'buz',
        value: 'buz',
        score: 1,
        meta: 'field',
        version: '0.0.0',
        description: 'String | Undefined',
      },
      {
        name: 'foo',
        value: 'foo',
        score: 1,
        meta: 'field',
        version: '0.0.0',
        description: 'Number | Undefined',
      },
    ]);
  });
});

describe('useFieldStoreService', function () {
  afterEach(cleanup);

  const { renderHookWithActiveConnection } =
    createPluginTestHelpers(FieldStorePlugin);

  it('keeps the types a tab has seen when many other collections are opened', async function () {
    const { result } = await renderHookWithActiveConnection(() => ({
      tab: useFieldStoreService(),
      others: useFieldStoreService(),
    }));
    const { tab, others } = result.current;
    await tab.updateFieldsFromDocuments('shop.orders', [
      { counter: 1, name: 'lamp' },
    ]);
    for (let i = 0; i < 32; i++) {
      await others.updateFieldsFromDocuments(`shop.other${i}`, [{ a: 1 }]);
    }
    expect(others.getSchemaFieldsForNamespace('shop.orders')).to.equal(
      undefined
    );
    expect(
      tab.getSchemaFieldsForNamespace('shop.orders')?.counter.type
    ).to.equal('Number');
    await tab.updateFieldsFromDocuments('shop.orders', [{ name: 'desk' }]);
    expect(
      tab.getSchemaFieldsForNamespace('shop.orders')?.counter.type
    ).to.equal('Number');
  });
});
