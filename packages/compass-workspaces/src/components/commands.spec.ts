import type { ContextType } from 'react';
import { createElement } from 'react';
import { Provider } from 'react-redux';
import { expect } from 'chai';
import { TestMongoDBInstanceManager } from '@mongodb-js/compass-app-stores/provider';
import {
  fireEvent,
  render,
  renderHookWithConnections,
  screen,
} from '@mongodb-js/testing-library-compass';
import WorkspacesPlugin from '../index';
import {
  collectionSubtabSelected,
  getActiveTab,
  selectSide,
  getLocalAppRegistryForTab,
  openWorkspace,
  toggleSplit,
  updateCollectionInfo,
  selectTab,
  type WorkspacesState,
} from '../stores/workspaces';
import {
  getCollectionCommands,
  getViewKey,
  type DocumentCommands,
} from './collection-commands';
import GoToLauncher from './go-to-launcher';
import { WorkspaceTabContent } from './split-view';
import { WorkspacesStoreContext } from '../stores/context';
import { indexCommands, matchDestinations } from './go-to-index';

type WorkspaceContext = ContextType<typeof WorkspacesStoreContext>;
const StoreProvider = Provider<
  Parameters<WorkspaceContext['store']['dispatch']>[0],
  WorkspacesState
>;

describe('Collection commands', function () {
  const mac = navigator.userAgent.includes('Mac');
  const mod = { ctrlKey: !mac, metaKey: mac };

  function press(target: Element, code: string, options?: KeyboardEventInit) {
    return fireEvent.keyDown(target, { code, ...options });
  }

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
    expect(matchDestinations(rows, 'json view')[0].detail).to.match(/\+K J$/);
    expect(matchDestinations(rows, 'focus sort')[0].label).to.equal(
      'Focus Sort'
    );
    expect(commands.map((c) => c.key)).not.to.include('N');
  });
  it('shows both bindings and reserves only unambiguous view keys', function () {
    const { store, open } = setup();
    open('test.a');
    for (const [at, key] of ['L', 'J', 'T'].entries()) {
      const code = 'Digit' + (at + 1);
      const event = { code, altKey: true, metaKey: mac };
      expect(getViewKey(new KeyboardEvent('keydown', event))).to.equal(key);
      const command = getCollectionCommands(store).find(
        (cmd) => cmd.key === key
      );
      expect(command?.shortcut).to.equal(
        `${mac ? 'Cmd+Option' : 'Alt'}+${at + 1} / ${mac ? 'Cmd' : 'Ctrl'}+K ${key}`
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
  it('shows the direct bindings before their chords', function () {
    const { store, open } = setup();
    open('test.a');
    const prefix = mac ? 'Cmd' : 'Ctrl';
    const shortcuts = getCollectionCommands(store).map(
      (command) => command.shortcut
    );
    expect(shortcuts).to.include.members([
      `${prefix}+Enter / ${prefix}+K Enter`,
      `${prefix}+L / ${prefix}+K F`,
      `${prefix}+E / ${prefix}+K E`,
      `F5 / ${prefix}+K H`,
    ]);
  });

  it('runs the direct keys and the chord in the focused collection pane', function () {
    const { store, open } = setup();
    const calls: string[] = [];
    const panes = ['test.a', 'test.b'].map((namespace, index) => {
      open(namespace).on(
        'get-document-commands',
        (accept: (commands: DocumentCommands) => void) =>
          accept({
            find: () => calls.push(namespace + ' find'),
            filter: () => calls.push(namespace + ' filter'),
            explain: () => calls.push(namespace + ' explain'),
            refresh: () => calls.push(namespace + ' refresh'),
          })
      );
      const tab = getActiveTab(store.getState());
      if (!tab) throw new Error('Missing collection tab');
      const side = index === 0 ? 'left' : 'right';
      return createElement(WorkspaceTabContent, {
        key: tab.id,
        tabId: tab.id,
        position: side,
        isActive: false,
        onActivate: () => store.dispatch(selectSide(side)),
        children: createElement(
          'form',
          { 'data-testid': 'query-bar' },
          createElement('input', { 'aria-label': namespace + ' filter' }),
          createElement('div', {
            'aria-label': namespace + ' sort',
            role: 'textbox',
            contentEditable: true,
            className: 'cm-content',
          })
        ),
      });
    });
    store.dispatch(toggleSplit());
    render(
      createElement(StoreProvider, {
        context: WorkspacesStoreContext,
        store,
        children: [createElement(GoToLauncher, { key: 'launcher' }), ...panes],
      })
    );

    const filter = screen.getByRole('textbox', { name: 'test.a filter' });
    const sort = screen.getByRole('textbox', { name: 'test.b sort' });
    filter.focus();
    press(filter, 'Enter', mod);
    press(filter, 'KeyL', mod);
    press(filter, 'KeyE', mod);
    press(filter, 'F5');
    press(filter, 'KeyK', mod);
    press(filter, 'KeyH');
    press(filter, 'KeyY', { ...mod, shiftKey: true });
    press(filter, 'KeyH');

    if (!(sort instanceof HTMLElement)) throw new Error('Missing sort field');
    sort.tabIndex = 0;
    sort.focus();
    press(sort, 'NumpadEnter', mod);
    press(sort, 'KeyL', mod);
    press(sort, 'F5', { repeat: true });
    expect(calls).to.deep.equal([
      'test.a find',
      'test.a filter',
      'test.a explain',
      'test.a refresh',
      'test.a refresh',
      'test.b find',
      'test.b filter',
    ]);
  });

  it('runs the direct keys from a button that stops key events', function () {
    const { store, open } = setup();
    const calls: string[] = [];
    open('test.a').on(
      'get-document-commands',
      (accept: (commands: DocumentCommands) => void) =>
        accept({
          find: () => calls.push('find'),
          filter: () => calls.push('filter'),
          explain: () => calls.push('explain'),
          refresh: () => calls.push('refresh'),
        })
    );
    render(
      createElement(StoreProvider, {
        context: WorkspacesStoreContext,
        store,
        children: [
          createElement(GoToLauncher, { key: 'launcher' }),
          createElement(
            'button',
            {
              key: 'button',
              onKeyDownCapture: (event) => event.stopPropagation(),
            },
            'List'
          ),
        ],
      })
    );
    const button = screen.getByRole('button', { name: 'List' });
    press(button, 'Enter', mod);
    press(button, 'KeyL', mod);
    press(button, 'KeyE', mod);
    press(button, 'F5');
    expect(calls).to.deep.equal(['find', 'filter', 'explain', 'refresh']);
  });

  it('leaves every direct Documents key local to other collection subtabs', function () {
    const { store, open } = setup();
    open('test.a');
    const tab = getActiveTab(store.getState());
    if (tab?.type !== 'Collection') throw new Error('Missing collection tab');
    render(
      createElement(StoreProvider, {
        context: WorkspacesStoreContext,
        store,
        children: [
          createElement(GoToLauncher, { key: 'launcher' }),
          createElement(
            'form',
            { key: 'query', 'data-testid': 'query-bar' },
            createElement('input', { 'aria-label': 'Filter' })
          ),
        ],
      })
    );
    const subtabs: Parameters<typeof collectionSubtabSelected>[1][] = [
      'Aggregations',
      'Indexes',
      'Schema',
    ];
    for (const subTab of subtabs) {
      store.dispatch(collectionSubtabSelected(tab.id, subTab));
      for (const target of [
        document.body,
        screen.getByRole('textbox', { name: 'Filter' }),
      ]) {
        for (const code of ['Enter', 'NumpadEnter', 'KeyE', 'KeyL']) {
          expect(press(target, code, mod), code).to.equal(true);
        }
        expect(press(target, 'F5')).to.equal(true);
        for (const code of ['Digit1', 'Digit2', 'Digit3']) {
          expect(
            press(target, code, { altKey: true, metaKey: mac }),
            code
          ).to.equal(true);
        }
        expect(getActiveTab(store.getState())).to.include({ subTab });
      }
    }
  });

  it('leaves editor bindings, dialogs and non-collection tabs alone', function () {
    const { store, open } = setup();
    const calls: string[] = [];
    open('test.a').on(
      'get-document-commands',
      (accept: (commands: DocumentCommands) => void) =>
        accept({
          find: () => calls.push('find'),
          explain: () => calls.push('explain'),
          refresh: () => calls.push('refresh'),
        })
    );
    const { rerender } = render(
      createElement(StoreProvider, {
        context: WorkspacesStoreContext,
        store,
        children: [
          createElement(GoToLauncher, { key: 'launcher' }),
          createElement('div', {
            key: 'editor',
            'aria-label': 'Document editor',
            role: 'textbox',
            contentEditable: true,
            className: 'cm-content',
            onKeyDown: (event) => {
              if (event.code === 'KeyE') event.preventDefault();
            },
          }),
        ],
      })
    );
    const editor = screen.getByRole('textbox', { name: 'Document editor' });
    expect(press(editor, 'Enter', mod)).to.equal(true);
    press(editor, 'KeyE', mod);
    expect(calls).to.be.empty;

    rerender(
      createElement(StoreProvider, {
        context: WorkspacesStoreContext,
        store,
        children: [
          createElement(GoToLauncher, { key: 'launcher' }),
          createElement('div', { key: 'dialog', role: 'dialog' }),
        ],
      })
    );
    const dialog = screen.getByRole('dialog');
    expect(press(dialog, 'KeyK', mod)).to.equal(true);
    expect(press(dialog, 'F5')).to.equal(true);

    rerender(
      createElement(StoreProvider, {
        context: WorkspacesStoreContext,
        store,
        children: createElement(GoToLauncher, { key: 'launcher' }),
      })
    );
    for (const tab of [
      { type: 'Shell', connectionId: 'lab' },
      { type: 'My Queries' },
    ] satisfies Parameters<typeof openWorkspace>[0][]) {
      store.dispatch(openWorkspace(tab, { newTab: true }));
      expect(press(document.body, 'KeyK', mod)).to.equal(true);
      expect(press(document.body, 'F5')).to.equal(true);
    }
    expect(calls).to.be.empty;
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
  it('hides write commands and invalidates a previously collected Insert command when the type changes', function () {
    const { store, open } = setup();
    const registry = open('test.a');
    store.dispatch(
      updateCollectionInfo('lab.test.a', {
        isTimeSeries: false,
        isReadonly: false,
        inferredFromPrivileges: false,
      })
    );
    let blocked = false;
    let inserts = 0;
    registry.on(
      'get-collection-write-blocked',
      (respond: (value: boolean) => void) => respond(blocked)
    );
    registry.on(
      'get-document-commands',
      (accept: (commands: DocumentCommands) => void) =>
        accept({ insert: () => inserts++ })
    );

    const insert = getCollectionCommands(store).find(({ key }) => key === 'N');
    expect(insert).to.exist;
    insert?.run();
    expect(inserts).to.equal(1);

    blocked = true;
    expect(getCollectionCommands(store).map(({ key }) => key)).to.satisfy(
      (keys: string[]) => !keys.includes('N') && !keys.includes('I')
    );
    insert?.run();
    expect(inserts).to.equal(1);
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
