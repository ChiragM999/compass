import { expect } from 'chai';
import { TestMongoDBInstanceManager } from '@mongodb-js/compass-app-stores/provider';
import { renderHookWithConnections } from '@mongodb-js/testing-library-compass';
import WorkspacesPlugin from '../index';
import {
  getActiveTab,
  getLocalAppRegistryForTab,
  openWorkspace,
  toggleSplit,
  selectTab,
} from '../stores/workspaces';
import {
  getCollectionCommands,
  getViewKey,
  type DocumentCommands,
} from './collection-commands';
import { indexCommands, matchDestinations } from './go-to-index';

describe('Collection commands', function () {
  function setup() {
    const Plugin = WorkspacesPlugin.withMockServices({
      instancesManager: new TestMongoDBInstanceManager(),
    });
    const { result } = renderHookWithConnections(() =>
      Plugin.useActivate({ onActiveWorkspaceTabChange: () => undefined })
    );
    const { store } = result.current;
    function open(namespace: string) {
      store.dispatch(
        openWorkspace(
          { type: 'Collection', namespace, connectionId: 'lab' },
          { newTab: true }
        )
      );
      return getLocalAppRegistryForTab(store.getState().activeTabId ?? '');
    }
    function run(key: string) {
      const cmd = getCollectionCommands(store).find((c) => c.key === key);
      if (!cmd) throw Error('Missing ' + key);
      cmd.run();
    }
    return { store, open, run };
  }
  it('limits shortcuts to collections, with one distinct key per action', function () {
    const { store, open } = setup();
    store.dispatch(openWorkspace({ type: 'My Queries' }));
    expect(getCollectionCommands(store)).to.be.empty;
    open('test.a');
    const commands = getCollectionCommands(store);
    expect(new Set(commands.map((c) => c.key)).size).to.equal(commands.length);
    const rows = indexCommands(commands);
    expect(matchDestinations(rows, 'json view')[0].detail).to.match(
      /Shift\+Y J$/
    );
    expect(matchDestinations(rows, 'focus sort')[0].label).to.equal(
      'Focus Sort'
    );
    expect(commands.map((c) => c.key)).not.to.include('N');
  });
  it('shows both bindings and reserves only unambiguous view keys', function () {
    const { store, open } = setup();
    open('test.a');
    const mac = navigator.userAgent.includes('Mac');
    for (const [at, key] of ['L', 'J', 'T'].entries()) {
      const code = 'Digit' + (at + 1);
      const event = { code, altKey: true, metaKey: mac };
      expect(getViewKey(new KeyboardEvent('keydown', event))).to.equal(key);
      const command = getCollectionCommands(store).find(
        (cmd) => cmd.key === key
      );
      expect(command?.shortcut).to.equal(
        `${mac ? 'Cmd+Option' : 'Alt'}+${at + 1} / ${mac ? 'Cmd' : 'Ctrl'}+Shift+Y ${key}`
      );
      for (const props of [
        { altKey: false },
        { ctrlKey: true },
        { shiftKey: true },
        { metaKey: !mac },
        { code: 'Digit4' },
      ]) {
        expect(
          getViewKey(new KeyboardEvent('keydown', { ...event, ...props }))
        ).to.equal(undefined);
      }
    }
  });
  it('targets only the active pane and hides unavailable actions', function () {
    const { store, open, run } = setup();
    const calls: string[] = [];
    for (const ns of ['test.a', 'test.b']) {
      open(ns).on(
        'get-document-commands',
        (accept: (commands: DocumentCommands) => void) =>
          accept({ json: () => calls.push(ns) })
      );
    }
    store.dispatch(toggleSplit());
    expect(getCollectionCommands(store).map((c) => c.key)).not.to.include('R');
    run('J');
    store.dispatch(selectTab(0));
    run('J');
    expect(calls).to.deep.equal(['test.b', 'test.a']);
  });
  it('waits for Documents once and cancels on navigation', function () {
    const { store, open, run } = setup();
    const registry = open('test.a');
    let focused = 0;
    registry.on(
      'get-document-commands',
      (accept: (commands: DocumentCommands) => void) =>
        accept({ sort: () => focused++ })
    );
    run('A');
    run('S');
    expect(getActiveTab(store.getState())).to.have.property(
      'subTab',
      'Documents'
    );
    expect(focused).to.equal(0);
    registry.emit('document-commands-ready');
    run('B');
    run('S');
    run('V');
    registry.emit('document-commands-ready');
    expect(focused).to.equal(1);
  });
});
