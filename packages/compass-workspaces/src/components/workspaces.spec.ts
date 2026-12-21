import { expect } from 'chai';
import { renderHook, waitFor } from '@mongodb-js/testing-library-compass';
import type { WorkspaceTab } from '@mongodb-js/workspace-info';
import { useMountedTabIds } from './workspaces';

function collection(id: string): WorkspaceTab {
  return {
    type: 'Collection',
    id,
    connectionId: 'lab',
    namespace: 'db.' + id,
    subTab: 'Documents',
  };
}

describe('useMountedTabIds', function () {
  const first = collection('first');
  const second = collection('second');
  const third = collection('third');
  const tabs = [first, second, third];

  function renderTabs() {
    const initialProps: {
      open: WorkspaceTab[];
      active: WorkspaceTab | null;
      split?: boolean;
      other?: WorkspaceTab;
    } = { open: tabs, active: third };
    return renderHook(
      ({ open, active, split, other }) =>
        useMountedTabIds(open, !!split, active, other),
      { initialProps }
    );
  }

  it('skips cold neighbours closed in the same frame and mounts the survivor', async function () {
    const { result, rerender } = renderTabs();
    expect(result.current).to.deep.equal(['third']);
    rerender({ open: [first, second], active: second });
    expect(result.current).to.be.empty;
    rerender({ open: [first], active: first });
    expect(result.current).to.be.empty;
    await waitFor(() => expect(result.current).to.deep.equal(['first']));
  });

  it('keeps cached neighbours and explicit selections immediate', function () {
    const { result, rerender } = renderTabs();
    rerender({ open: tabs, active: second });
    expect(result.current).to.deep.equal(['second', 'third']);
    rerender({ open: [first, third], active: third });
    expect(result.current).to.deep.equal(['third']);
    rerender({ open: [first], active: first });
    expect(result.current).to.be.empty;
    rerender({ open: [first, second], active: second });
    expect(result.current).to.deep.equal(['second']);
  });

  it('shows both sides immediately and preserves the unfocused side with an empty split', function () {
    const { result, rerender } = renderTabs();
    rerender({
      open: [first, second],
      active: second,
      split: true,
      other: first,
    });
    expect(result.current).to.deep.equal(['second', 'first']);
    rerender({ open: [first], active: null, split: true, other: first });
    expect(result.current).to.deep.equal(['first']);
  });

  it('never defers a non-collection or retains a closed tab', function () {
    const { result, rerender } = renderTabs();
    const welcome: WorkspaceTab = { id: 'welcome', type: 'Welcome' };
    rerender({ open: [welcome, third], active: third });
    rerender({ open: [welcome], active: welcome });
    expect(result.current).to.deep.equal(['welcome']);
    rerender({ open: [], active: null });
    expect(result.current).to.be.empty;
  });
});
