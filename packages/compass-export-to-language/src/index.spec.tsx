import React from 'react';
import sinon from 'sinon';
import * as transpiler from './modules/transpiler';
import {
  screen,
  render,
  within,
  waitFor,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import { prettify } from '@mongodb-js/compass-editor';
import ExportToLanguagePlugin from './';

const allTypesStr = `{
  0: true, 1: 1, 2: Long(100), 3: 0.001, 4: 0x1243, 5: 0o123,
  7: "str", 8: RegExp('10'), '8a': /abc/, '8b': RegExp('abc', 'i'),
  9: [1,2], 10: {x: 1}, 11: null, 12: undefined,
  100: Code("1", {x: 1}), '100a': Code("!"), 101: ObjectId(),
  103: DBRef("c", ObjectId()), 104: 1, 105: NumberInt(1), 106: Long(1),
  107: MinKey(), 108: MaxKey(), 110: Timestamp(1, 100),
  111: Symbol('1'), 112: Decimal128(1), 200: Date(), '201a': new Date(),
  '201b': ISODate(), '201c': new ISODate()
}`;

const allTypesPrettyStr = prettify(
  allTypesStr,
  'javascript-expression'
).replace(/\n/g, '');

describe('ExportToLanguagePlugin', function () {
  const dataService: any = {
    getConnectionString() {
      return Object.assign(new URL('mongodb://localhost:27020'), {
        clone() {
          return this;
        },
      });
    },
  };

  const Plugin = ExportToLanguagePlugin.withMockServices({ dataService });

  describe('on `open-query-export-to-language` event', function () {
    it('only transpiles when the dialog opens', async function () {
      const run = sinon.spy(transpiler, 'runTranspiler');
      try {
        const { localAppRegistry } = render(<Plugin namespace="db.coll" />);
        expect(run).not.to.have.been.called;
        localAppRegistry.emit('open-query-export-to-language', {
          filter: '{x: 1}',
        });
        await screen.findByTestId('export-to-language-output');
        expect(run).to.have.been.called;
      } finally {
        run.restore();
      }
    });

    it('should show query export to language modal', async function () {
      const { localAppRegistry } = render(
        <Plugin namespace="db.coll"></Plugin>
      );

      localAppRegistry.emit('open-query-export-to-language', {
        filter: allTypesStr,
      });

      expect(
        (await screen.findByTestId('export-to-language-input')).textContent
      ).to.eq(allTypesPrettyStr);
    });

    it('warns when Go leaves out the collation of a delete', async function () {
      const { localAppRegistry } = render(<Plugin namespace="shop.orders" />);
      localAppRegistry.emit(
        'open-query-export-to-language',
        { filter: '{ name: "a" }', collation: '{ locale: "en" }' },
        'Delete Query'
      );
      await screen.findByTestId('export-to-language-output');
      const warning = 'This export omits the query’s collation setting.';
      expect(screen.queryByText(warning)).to.not.exist;
      const outputField = within(
        screen.getByTestId('export-to-language-output-field')
      );
      userEvent.click(outputField.getByRole('button', { name: /Python/ }));
      userEvent.click(await screen.findByRole('option', { name: 'Go' }));
      expect(await screen.findByText(warning)).to.exist;
    });

    it('should show other query options in the export', async function () {
      const { localAppRegistry } = render(
        <Plugin namespace="db.coll"></Plugin>
      );

      localAppRegistry.emit('open-query-export-to-language', {
        filter: '{ foo: {$exists: true } }',
        project: '{ foo: 1 }',
        sort: '{ _id: -1 }',
        limit: '10',
      });

      userEvent.click(
        await screen.findByRole('checkbox', { name: 'Include Driver Syntax' }),
        undefined,
        { skipPointerEventsCheck: true }
      );

      const expected = `# Requires the PyMongo package.
# https://api.mongodb.com/python/current

client = MongoClient('mongodb://localhost:27020')
filter={
    'foo': {
        '$exists': True
    }
}
project={
    'foo': 1
}
sort=list({
    '_id': -1
}.items())
limit=10

result = client['db']['coll'].find(
  filter=filter,
  projection=project,
  sort=sort,
  limit=limit
)
`.replace(/\n/g, '');

      await waitFor(() => {
        expect(
          screen.getByTestId('export-to-language-output').textContent
        ).to.eq(expected);
      });
    });
  });

  describe('on `open-aggregation-export-to-language` event', function () {
    it('should show aggregation export to language modal', async function () {
      const { localAppRegistry } = render(
        <Plugin namespace="db.coll"></Plugin>
      );

      localAppRegistry.emit('open-aggregation-export-to-language', allTypesStr);

      expect(
        (await screen.findByTestId('export-to-language-input')).textContent
      ).to.eq(allTypesPrettyStr);
    });
  });

  describe('on "Copy" button clicked', function () {
    it('should emit telemetry event', async function () {
      const { localAppRegistry, track } = render(
        <Plugin namespace="db.coll"></Plugin>
      );

      localAppRegistry.emit('open-aggregation-export-to-language', '[]');

      track.resetHistory();

      userEvent.click(
        within(
          await screen.findByTestId('export-to-language-output-field')
        ).getByRole('button', { name: 'Copy' })
      );
      await waitFor(() => {
        expect(track).to.have.been.calledWith('Aggregation Exported', {
          language: 'python',
          with_import_statements: false,
          with_drivers_syntax: false,
          with_builders: false,
          num_stages: 0,
          connection_id: 'TEST',
        });
      });
    });
  });
});
