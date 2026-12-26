import React from 'react';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';
import HadronDocument from '@mongodb-js/hadron-document';
import { act } from '@mongodb-js/testing-library-compass';
import type { VirtualListRef } from '@mongodb-js/compass-components';
import VirtualizedDocumentListView from '../src/components/virtualized-document-list-view';
import { renderWithQueryBar } from './render-with-query-bar';
import {
  renderTable,
  scrollGrid,
  useTableViewport,
} from './document-table-helper';

const fields = ['_id'];
const layout = {
  fields,
  only: false,
  canPin: true,
  toggle() {},
  setRevealed() {},
};

function documents() {
  return Array.from({ length: 100 }, (_, row) => {
    const source: Record<string, number> = Object.create(null);
    source._id = row;
    for (let field = 1; field < 150; field++) {
      source['field' + field] = field % 5 ? row * field : 1764547200000;
    }
    return new HadronDocument(source);
  });
}

describe('Document render benchmark', function () {
  this.timeout(120_000);
  useTableViewport();

  for (const view of ['List', 'Table']) {
    it(view, async function () {
      const preferences = await createSandboxFromDefaultPreferences();
      const mount: number[] = [];
      const scroll: number[] = [];
      for (let run = 0; run < 9; run++) {
        const docs = documents();
        const listRef: VirtualListRef = React.createRef();
        const start = performance.now();
        const result =
          view === 'List'
            ? renderWithQueryBar(
                <VirtualizedDocumentListView
                  docs={docs}
                  isEditable={false}
                  fieldLayout={layout}
                  listRef={listRef}
                  __TEST_LIST_HEIGHT={306}
                />,
                { preferences }
              )
            : renderTable(docs, [], {
                pinnedColumns: fields,
                onlyChosen: false,
              });
        const mounted = performance.now();
        for (let index = 5; index < 100; index += 5) {
          if (view === 'List') {
            act(() => listRef.current?.scrollToItem(index));
          } else {
            scrollGrid(0, index * 28);
          }
        }
        const scrolled = performance.now();
        result.unmount();
        if (run >= 2) {
          mount.push(mounted - start);
          scroll.push(scrolled - mounted);
        }
      }
      const median = (samples: number[]) => {
        samples.sort((a, b) => a - b);
        return samples[Math.floor(samples.length / 2)].toFixed(1);
      };
      process.stdout.write(
        `${view}: mount ${median(mount)} ms, 19 scroll steps ${median(scroll)} ms\n`
      );
    });
  }
});
