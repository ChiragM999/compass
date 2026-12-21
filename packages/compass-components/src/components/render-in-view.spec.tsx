import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  act,
  cleanup,
  render,
  screen,
} from '@mongodb-js/testing-library-compass';

// Load only this module with the browser path enabled. The normal jsdom
// fixture renders every item and has no layout or scroll events.
function loadObservedComponent() {
  const id = require.resolve('./render-in-view');
  const cached = require.cache[id];
  const env = process.env.NODE_ENV;
  const listener = sinon.stub(window, 'addEventListener');
  try {
    delete require.cache[id];
    process.env.NODE_ENV = 'development';
    const module: typeof import('./render-in-view') = require('./render-in-view');
    return module.RenderInView;
  } finally {
    process.env.NODE_ENV = env;
    if (cached) {
      require.cache[id] = cached;
    } else {
      delete require.cache[id];
    }
    listener.restore();
  }
}

describe('RenderInView', function () {
  const RenderInView = loadObservedComponent();
  const observers: Observer[] = [];
  class Observer extends IntersectionObserver {
    disconnect = sinon.spy();
    private readonly callback: IntersectionObserverCallback;
    constructor(callback: IntersectionObserverCallback) {
      super(callback);
      this.callback = callback;
      observers.push(this);
    }
    notify(target: Element, isIntersecting: boolean, height = 80) {
      const rect = new window.DOMRect(0, 0, 100, height);
      act(() => {
        this.callback(
          [
            {
              target,
              isIntersecting,
              time: 0,
              rootBounds: null,
              boundingClientRect: rect,
              intersectionRect: rect,
              intersectionRatio: isIntersecting ? 1 : 0,
            },
          ],
          this
        );
      });
    }
  }

  beforeEach(function () {
    sinon.replace(globalThis, 'IntersectionObserver', Observer);
  });

  afterEach(function () {
    cleanup();
    observers.length = 0;
    sinon.restore();
  });

  function field(keepRendered: boolean, renderAhead = false) {
    return (
      <RenderInView
        estimatedHeight={50}
        keepRendered={keepRendered}
        renderAhead={renderAhead}
      >
        {() => <span>field</span>}
      </RenderInView>
    );
  }

  it('reserves the estimate until entry and measures again after switching modes', function () {
    const { container, rerender } = render(field(true));
    const element = container.firstElementChild;
    if (!(element instanceof HTMLElement))
      throw new Error('Missing placeholder');
    const checkVisibility = sinon.stub().returns(true);
    element.checkVisibility = checkVisibility;
    observers[0].notify(element, false);
    expect(checkVisibility).not.to.have.been.called;
    expect(element.style.height).to.equal('50px');
    observers[0].notify(element, true);
    expect(observers[0].disconnect).to.have.been.calledOnce;
    expect(screen.getByText('field')).to.exist;
    rerender(field(false));
    checkVisibility.returns(false);
    observers[1].notify(element, false, 0);
    expect(screen.getByText('field')).to.exist;
    checkVisibility.returns(true);
    rerender(field(true));
    observers[2].notify(element, false, 91.5);
    expect(element.style.height).to.equal('91.5px');
    expect(screen.queryByText('field')).not.to.exist;
    observers[2].notify(element, true);
    expect(screen.getByText('field')).to.exist;
  });

  it('releases an offscreen renderAhead field when its tab stays hidden', function () {
    const clock = sinon.useFakeTimers();
    const { container } = render(field(false, true));
    const element = container.firstElementChild;
    if (!(element instanceof HTMLElement))
      throw new Error('Missing placeholder');
    element.checkVisibility = () => true;
    observers[0].notify(element, true);
    observers[0].notify(element, false, 120);
    observers[1].notify(element, false);
    expect(screen.getByText('field')).to.exist;
    act(() => {
      clock.tick(30000);
    });
    expect(screen.queryByText('field')).not.to.exist;
    expect(element.style.height).to.equal('120px');
  });
});
