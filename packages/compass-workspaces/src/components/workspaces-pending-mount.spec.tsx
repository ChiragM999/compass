import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { expect } from 'chai';
import type { WorkspaceTab } from '@mongodb-js/workspace-info';
import { useMountedTabIds } from './workspaces';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const tabs = ['first', 'second'].map(
  (id): WorkspaceTab => ({
    type: 'Collection',
    id,
    connectionId: 'lab',
    namespace: 'db.' + id,
    subTab: 'Documents',
  })
);

function SlowRow() {
  const until = performance.now() + 3;
  while (performance.now() < until);
  return null;
}

const Pane = React.memo(function Pane({ id }: { id: string }) {
  return (
    <div data-pane={id}>
      {Array.from({ length: 15 }, (_, i) => (
        <SlowRow key={i} />
      ))}
    </div>
  );
});

function App({ open }: { open: WorkspaceTab[] }) {
  const [, setTop] = useState(0);
  const active = open[open.length - 1];
  return (
    <div id="sidebar" onScroll={() => setTop((top) => top + 1)}>
      {useMountedTabIds(open, false, active).map((id) => (
        <Pane key={id} id={id} />
      ))}
    </div>
  );
}

describe('mounting the tab exposed by a close', function () {
  // act() finishes every update at once and would hide a starved mount
  const actKey = 'IS_REACT_ACT_ENVIRONMENT';
  let actValue: unknown;
  let host: HTMLElement;

  beforeEach(function () {
    actValue = Reflect.get(globalThis, actKey);
    Reflect.set(globalThis, actKey, false);
    host = document.createElement('div');
    document.body.append(host);
  });

  afterEach(function () {
    Reflect.set(globalThis, actKey, actValue);
    host.remove();
  });

  it('is not held up by scrolling the sidebar', async function () {
    this.timeout(10_000);
    const root = createRoot(host);
    flushSync(() => root.render(<App open={tabs} />));
    await wait(50);
    flushSync(() => root.render(<App open={tabs.slice(0, 1)} />));
    expect(host.querySelector('[data-pane]')).to.not.exist;

    const scroll = setInterval(() => {
      host.querySelector('#sidebar')?.dispatchEvent(new Event('scroll'));
    }, 8);
    const start = performance.now();
    while (
      !host.querySelector('[data-pane="first"]') &&
      performance.now() - start < 6000
    ) {
      await wait(5);
    }
    clearInterval(scroll);
    const blank = performance.now() - start;
    root.unmount();
    expect(blank).to.be.lessThan(1500);
  });
});
