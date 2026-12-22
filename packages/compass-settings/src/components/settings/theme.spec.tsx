import React from 'react';
import {
  cleanup,
  render,
  screen,
  within,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { ThemeProvider } from '@mongodb-js/compass-components';
import { spy } from 'sinon';
import { expect } from 'chai';

import { Provider } from 'react-redux';
import configureStore from '../../../test/configure-store';
import { fetchSettings } from '../../stores/settings';
import { ThemeSettings } from './theme';

describe('ThemeSettings', function () {
  let container: HTMLElement;
  let onChangeSpy: sinon.SinonSpy;
  let store: ReturnType<typeof configureStore>;

  beforeEach(async function () {
    onChangeSpy = spy();
    store = configureStore();
    await store.dispatch(fetchSettings());
    render(
      <Provider store={store}>
        <ThemeSettings
          onChange={onChangeSpy}
          preferenceStates={{}}
          themeValue="LIGHT"
        />
      </Provider>
    );
    container = screen.getByTestId('theme-settings');
  });

  afterEach(function () {
    cleanup();
  });

  it('calls onChange when choosing the OS sync checkbox', function () {
    expect(onChangeSpy.calledOnce).to.be.false;
    const checkbox = within(container).getByTestId('use-os-theme');
    userEvent.click(checkbox, undefined, {
      skipPointerEventsCheck: true,
    });
    expect(onChangeSpy.calledWith('theme', 'OS_THEME')).to.be.true;
  });

  it('calls onChange when picking another theme', function () {
    expect(onChangeSpy.calledOnce).to.be.false;
    const radio = within(container).getByRole('radio', { name: 'Dark Theme' });
    userEvent.click(radio, undefined, {
      skipPointerEventsCheck: true,
    });
    expect(onChangeSpy.calledWith('theme', 'DARK')).to.be.true;
  });

  for (const darkMode of [true, false]) {
    it(`keeps the ${darkMode ? 'dark' : 'light'} theme when the OS sync is turned off`, function () {
      cleanup();
      render(
        <ThemeProvider
          theme={{ theme: darkMode ? 'Dark' : 'Light', enabled: true }}
        >
          <Provider store={store}>
            <ThemeSettings
              onChange={onChangeSpy}
              preferenceStates={{}}
              themeValue="OS_THEME"
            />
          </Provider>
        </ThemeProvider>
      );
      userEvent.click(screen.getByTestId('use-os-theme'), undefined, {
        skipPointerEventsCheck: true,
      });
      expect(onChangeSpy).to.have.been.calledOnceWith(
        'theme',
        darkMode ? 'DARK' : 'LIGHT'
      );
    });
  }

  it('changes shellFollowsCompassTheme value when option is clicked', function () {
    const checkbox = within(container).getByRole('checkbox', {
      name: /Use the App Theme in the Shell/,
    }) as HTMLInputElement;
    expect(checkbox.checked).to.be.false;
    userEvent.click(checkbox, undefined, {
      skipPointerEventsCheck: true,
    });
    expect(checkbox.checked).to.be.true;
  });
});
