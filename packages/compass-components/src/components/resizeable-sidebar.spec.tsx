import React from 'react';
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import ResizableSidebar, { defaultSidebarWidth } from './resizeable-sidebar';

describe('ResizableSidebar', function () {
  const storageKey = 'test-sidebar-width';

  afterEach(function () {
    localStorage.removeItem(storageKey);
  });

  it('forgets the stored width when it is set back to the default', async function () {
    localStorage.setItem(storageKey, '350');
    render(
      <ResizableSidebar storageKey={storageKey}>
        <div />
      </ResizableSidebar>
    );
    const handle = screen.getByRole('slider');
    expect(handle).to.have.property('value', '350');
    fireEvent.change(handle, { target: { value: defaultSidebarWidth } });
    await waitFor(() => {
      expect(localStorage.getItem(storageKey)).to.equal(null);
    });
  });
});
