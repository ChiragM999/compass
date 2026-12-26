import React from 'react';
import {
  cleanup,
  render,
  screen,
  within,
  userEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import { CompassWebPreferencesAccess } from '@mongodb-js/compass-preferences-model/provider';
import { Provider } from 'react-redux';
import configureStore from '../../../test/configure-store';
import { closeModal, fetchSettings, saveSettings } from '../../stores/settings';
import { DataSettings } from './data';

describe('DataSettings', function () {
  let container: HTMLElement;
  let store: ReturnType<typeof configureStore>;

  function getSettings() {
    return store.getState().settings.settings;
  }

  beforeEach(async function () {
    store = configureStore();
    await store.dispatch(fetchSettings());
    const component = () => (
      <Provider store={store}>
        <DataSettings />
      </Provider>
    );
    render(component());
    container = screen.getByTestId('data-settings');
  });

  afterEach(function () {
    cleanup();
  });

  const settings: (keyof ReturnType<typeof getSettings>)[] = [
    'enableDbAndCollStats',
    'inferNamespacesFromPrivileges',
    'showHiddenNamespaces',
  ];
  settings.forEach((option) => {
    it(`renders ${option}`, function () {
      expect(within(container).getByTestId(option)).to.exist;
    });
    it(`changes ${option} value when option is clicked`, function () {
      const checkbox = within(container).getByTestId(option);
      const initialValue = getSettings()[option];
      userEvent.click(checkbox, undefined, {
        skipPointerEventsCheck: true,
      });
      expect(getSettings()).to.have.property(option, !initialValue);
    });
  });

  it('renders defaultSortOrder', function () {
    expect(within(container).getByTestId('defaultSortOrder')).to.exist;
  });

  it('changes defaultSortOrder value when selecting an option', async function () {
    userEvent.click(within(container).getByTestId('defaultSortOrder'));
    const option = await within(container).findByText('_id: 1');
    userEvent.click(option);
    expect(getSettings()).to.have.property('defaultSortOrder', '{ _id: 1 }');
  });

  it('renders legacyUUIDDisplayEncoding', function () {
    expect(within(container).getByTestId('legacyUUIDDisplayEncoding')).to.exist;
  });

  it('changes legacyUUIDDisplayEncoding value when selecting an option', async function () {
    userEvent.click(within(container).getByTestId('legacyUUIDDisplayEncoding'));
    const option = await within(container).findByText('Legacy Java UUID');
    userEvent.click(option);
    expect(getSettings()).to.have.property(
      'legacyUUIDDisplayEncoding',
      'LegacyJavaUUID'
    );
  });

  ['maxTimeMS'].forEach((option) => {
    it(`renders ${option}`, function () {
      expect(
        within(container).getByRole('spinbutton', {
          name: 'Time Limit for Database Operations',
        })
      ).to.exist;
    });
    it(`changes ${option} value when typing in the input`, function () {
      const field = within(container).getByRole('spinbutton', {
        name: 'Time Limit for Database Operations',
      });
      userEvent.type(field, '42');
      expect(getSettings()).to.have.property(option, 42);
      userEvent.clear(field);
      expect(getSettings()).to.have.property(option, undefined);
    });
  });

  it('saves named shortcuts to preferences and discards later unsaved edits', async function () {
    cleanup();
    const preferences = new CompassWebPreferencesAccess({}, {}, 'web');
    store = configureStore({ preferences });
    await store.dispatch(fetchSettings());
    render(
      <Provider store={store}>
        <DataSettings />
      </Provider>
    );
    userEvent.click(screen.getByRole('button', { name: 'Add shortcut' }));
    userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Yesterday');
    expect(preferences.getPreferences().dateShortcuts.items).to.be.empty;
    await store.dispatch(saveSettings());
    expect(preferences.getPreferences().dateShortcuts.items).to.deep.equal([
      { name: 'Yesterday', unit: 'day', start: -1, end: 0 },
    ]);
    await store.dispatch(fetchSettings());
    expect(screen.getByRole('textbox', { name: 'Name' })).to.have.value(
      'Yesterday'
    );
    userEvent.click(screen.getByRole('button', { name: 'Reset shortcuts' }));
    store.dispatch(closeModal());
    await store.dispatch(fetchSettings());
    expect(screen.getByRole('textbox', { name: 'Name' })).to.have.value(
      'Yesterday'
    );
  });

  context('query history', function () {
    let clears: number;

    beforeEach(async function () {
      cleanup();
      clears = 0;
      class PreferencesWithHistory extends CompassWebPreferencesAccess {
        queryHistory = {
          add: () => Promise.resolve(false),
          snapshot: () => Promise.resolve(undefined),
          size: () => Promise.resolve(0),
          onSizeChanged: () => () => {},
          remove: () => Promise.resolve(),
          clear: () => {
            clears++;
            return Promise.resolve();
          },
        };
      }
      const preferences = new PreferencesWithHistory({}, {}, 'desktop');
      store = configureStore({ preferences });
      await store.dispatch(fetchSettings());
      render(
        <Provider store={store}>
          <DataSettings />
        </Provider>
      );
    });

    it('defaults to 500 queries with values and supports other retention limits', async function () {
      expect(screen.getByTestId('enableQueryHistory')).to.have.property(
        'checked',
        true
      );
      expect(screen.getByTestId('queryHistoryKeepValues')).to.have.property(
        'checked',
        true
      );
      expect(getSettings().queryHistoryLimit).to.equal(500);
      userEvent.click(screen.getByRole('button', { name: /queries to keep/i }));
      userEvent.click(await screen.findByText('2,000'));
      await waitFor(() =>
        expect(getSettings().queryHistoryLimit).to.equal(2_000)
      );
      userEvent.click(screen.getByRole('button', { name: /queries to keep/i }));
      userEvent.click(await screen.findByText('Custom'));
      const custom = screen.getByRole('spinbutton', {
        name: 'Custom number of queries',
      });
      userEvent.clear(custom);
      userEvent.type(custom, '5001');
      userEvent.tab();
      expect(getSettings().queryHistoryLimit).to.equal(2_000);
      userEvent.clear(custom);
      userEvent.type(custom, '99');
      userEvent.tab();
      expect(getSettings().queryHistoryLimit).to.equal(2_000);
      userEvent.clear(custom);
      userEvent.type(custom, '4321');
      userEvent.tab();
      await waitFor(() =>
        expect(getSettings().queryHistoryLimit).to.equal(4321)
      );
    });

    it('requires confirmation before clearing history', async function () {
      userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
      expect(clears).to.equal(0);
      userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
      expect(clears).to.equal(0);
      userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
      userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
      expect(clears).to.equal(1);
    });
  });

  context('timezone', function () {
    let timezoneContainer: HTMLElement;

    function getTimezoneInput() {
      const input = within(timezoneContainer).getByLabelText(
        'Time Zone for Dates'
      ) as HTMLInputElement | null;
      if (!input) {
        throw new Error('Could not find timezone input');
      }
      return input;
    }

    function selectTimezone(timezone: string) {
      const input = getTimezoneInput();
      userEvent.click(input);
      userEvent.clear(input);
      userEvent.type(input, timezone);
      // The menu is rendered in a portal, outside of the settings container.
      const menu = document.querySelector(
        `#${input.getAttribute('aria-controls') as string}`
      ) as HTMLElement;
      userEvent.click(
        within(menu).getByRole('option', { name: new RegExp(timezone, 'i') }),
        undefined,
        { skipPointerEventsCheck: true }
      );
      userEvent.keyboard('{Escape}');
    }

    function getTimezoneDescription() {
      return within(timezoneContainer).getByTestId('timezone-description')
        .textContent;
    }

    beforeEach(function () {
      expect(getSettings()).to.have.property('timezone', 'UTC');

      timezoneContainer = within(container).getByTestId('setting-timezone');
      expect(timezoneContainer).to.exist;
    });

    it('explains where the data is stored', function () {
      expect(getTimezoneDescription()).to.match(
        /the data will still always be stored in utc\./i
      );
    });

    it('defaults to UTC and does not show daylight savings text', function () {
      expect(getTimezoneInput().value).to.equal('UTC+00:00');
      expect(getSettings()).to.have.property('timezone', 'UTC');
      expect(getTimezoneDescription()).to.not.match(
        /observes daylight savings/i
      );
    });

    it('changes the value of timezone - no daylight saving timezone', function () {
      selectTimezone('Africa/Algiers');

      expect(getSettings()).to.have.property('timezone', 'Africa/Algiers');
      expect(getTimezoneInput().value).to.include('Africa/Algiers');
      expect(getTimezoneDescription()).to.not.match(
        /observes daylight savings/i
      );
    });

    it('changes the value of timezone - daylight saving timezone', function () {
      selectTimezone('Europe/Berlin');

      expect(getSettings()).to.have.property('timezone', 'Europe/Berlin');
      expect(getTimezoneInput().value).to.include('Europe/Berlin');
      expect(getTimezoneDescription()).to.match(/observes daylight savings/i);
    });
  });
});
