import React from 'react';
import {
  cleanup,
  render,
  screen,
  within,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import { Provider } from 'react-redux';
import configureStore from '../../../test/configure-store';
import { fetchSettings } from '../../stores/settings';
import { GeneralSettings } from './general';

describe('GeneralSettings', function () {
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
        <GeneralSettings />
      </Provider>
    );
    render(component());
    container = screen.getByTestId('general-settings');
  });

  afterEach(function () {
    cleanup();
  });

  const settings: (keyof ReturnType<typeof getSettings>)[] = [
    'enableShell',
    'enableShowDialogOnQuit',
    'pollPerformanceInBackground',
    'enableDevTools',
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
});
