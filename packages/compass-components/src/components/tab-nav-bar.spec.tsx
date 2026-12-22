import React from 'react';
import {
  fireEvent,
  render,
  cleanup,
  screen,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';

import { TabNavBar } from './tab-nav-bar';
import { InteractivePopover } from './interactive-popover';
import { Modal } from './modals/modal';

function MockElement({ number }: { number: number }) {
  return <p>test-element-{number}</p>;
}

describe('TabNavBar Component', function () {
  let onTabClickedSpy: sinon.SinonSpy;

  afterEach(cleanup);

  describe('when rendered with tabs', function () {
    beforeEach(function () {
      const tabs = [
        {
          name: 'one',
          title: 'one',
          content: <MockElement key={1} number={1} />,
        },
        {
          name: 'two',
          title: 'two',
          content: <MockElement key={2} number={2} />,
        },
        {
          name: 'three',
          title: 'three',
          content: <MockElement key={3} number={3} />,
        },
        {
          name: 'four',
          title: <p key={'four'}>four</p>,
          content: <MockElement key={4} number={4} />,
        },
      ];
      onTabClickedSpy = sinon.spy();
      render(
        <TabNavBar
          tabs={tabs}
          aria-label="Test tabs label"
          onTabClicked={onTabClickedSpy}
          activeTabIndex={2}
        />
      );
    });

    it('should render the tabs', function () {
      expect(screen.getByText('one')).to.be.visible;
      expect(screen.getByText('two')).to.be.visible;
      expect(screen.getByText('three')).to.be.visible;
      expect(screen.getByText('four')).to.be.visible;
    });

    it('should not render the non-selected tab contents', function () {
      expect(screen.queryByText('test-element-1')).to.not.exist;
      expect(screen.queryByText('test-element-2')).to.not.exist;
      expect(screen.queryByText('test-element-4')).to.not.exist;
    });

    it('should render the selected tab contents', function () {
      expect(screen.getByText('test-element-3')).to.be.visible;
    });

    it('should call onTabClicked with the correct index when a tab is clicked', function () {
      fireEvent(
        screen.getByText('two'),
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
        })
      );

      expect(onTabClickedSpy.calledOnce).to.equal(true);
      expect(onTabClickedSpy.firstCall.args[0]).to.equal(1);
    });

    it('should render aria-label for the tabs', function () {
      expect(screen.getByLabelText('Test tabs label')).to.be.visible;
    });
  });

  describe('with tabs that stay mounted', function () {
    const mounts: string[] = [];
    const renders: string[] = [];

    beforeEach(function () {
      mounts.length = 0;
      renders.length = 0;
    });

    function Content({ name }: { name: string }) {
      renders.push(name);
      React.useEffect(() => {
        mounts.push(name);
        return () => {
          mounts.splice(mounts.indexOf(name), 1);
        };
      }, [name]);
      return <input aria-label={name} />;
    }

    function Tabs({
      active,
      kept = <Content name="kept" />,
    }: {
      active: number;
      kept?: React.ReactNode;
    }) {
      return (
        <TabNavBar
          aria-label="Tabs"
          activeTabIndex={active}
          onTabClicked={() => undefined}
          tabs={[
            { name: 'One', title: 'One', content: kept, keepMounted: true },
            {
              name: 'Two',
              title: 'Two',
              content: <Content name="also kept" />,
              keepMounted: true,
            },
            {
              name: 'Three',
              title: 'Three',
              content: <Content name="not kept" />,
            },
          ]}
        />
      );
    }

    it('mounts them with the first visit and keeps them after that', function () {
      const { rerender } = render(<Tabs active={2} />);
      expect(mounts).to.deep.eq(['not kept']);

      rerender(<Tabs active={0} />);
      expect(mounts).to.deep.eq(['kept']);
      const input = screen.getByLabelText('kept');

      rerender(<Tabs active={1} />);
      expect(mounts).to.deep.eq(['kept', 'also kept']);

      rerender(<Tabs active={2} />);
      expect(mounts).to.have.members(['kept', 'also kept', 'not kept']);

      rerender(<Tabs active={0} />);
      expect(mounts).to.have.members(['kept', 'also kept']);
      expect(screen.getByLabelText('kept')).to.eq(input);
    });

    it('takes hidden content out of rendering, and its test id away', function () {
      const { rerender } = render(<Tabs active={0} />);
      const pane = screen.getByTestId('one-content');
      expect(getComputedStyle(pane).zIndex).to.not.eq('-1');

      rerender(<Tabs active={1} />);
      expect(getComputedStyle(pane).zIndex).to.eq('-1');
      expect(screen.queryByTestId('one-content')).to.not.exist;
      expect(screen.getByTestId('two-content')).to.not.eq(pane);

      rerender(<Tabs active={0} />);
      expect(screen.getByTestId('one-content')).to.eq(pane);
      expect(getComputedStyle(pane).zIndex).to.not.eq('-1');
    });

    it('does not render hidden content together with the tab bar', function () {
      const { rerender } = render(<Tabs active={0} />);
      renders.length = 0;
      rerender(<Tabs active={1} />);
      rerender(<Tabs active={1} />);
      expect(renders).to.not.include('kept');
      rerender(<Tabs active={0} />);
      expect(renders).to.include('kept');
    });

    it('takes the focus away from hidden content', function () {
      const { rerender } = render(<Tabs active={0} />);
      screen.getByLabelText('kept').focus();
      expect(document.activeElement).to.eq(screen.getByLabelText('kept'));
      rerender(<Tabs active={1} />);
      expect(document.activeElement).to.eq(document.body);
    });

    it('keeps the focus of the shown content', function () {
      const { rerender } = render(<Tabs active={0} />);
      rerender(<Tabs active={1} />);
      screen.getByLabelText('also kept').focus();
      rerender(<Tabs active={1} />);
      expect(document.activeElement).to.eq(screen.getByLabelText('also kept'));
    });

    it('closes a dialog in hidden content until it is shown again', function () {
      const dialog = (
        <Modal open data-testid="dialog">
          Hello
        </Modal>
      );
      const { rerender } = render(<Tabs active={0} kept={dialog} />);
      expect(screen.getByTestId('dialog')).to.have.attribute('open');

      rerender(<Tabs active={1} kept={dialog} />);
      expect(screen.getByTestId('dialog')).to.not.have.attribute('open');

      rerender(<Tabs active={0} kept={dialog} />);
      expect(screen.getByTestId('dialog')).to.have.attribute('open');
    });

    it('closes a popover in hidden content', function () {
      const setOpen = sinon.spy();
      const popover = (
        <InteractivePopover<HTMLDivElement>
          open
          setOpen={setOpen}
          trigger={({ children, ref }) => <div ref={ref}>{children}</div>}
        >
          <button type="button">Inside</button>
        </InteractivePopover>
      );
      const { rerender } = render(<Tabs active={0} kept={popover} />);
      expect(setOpen).to.not.have.been.called;
      rerender(<Tabs active={1} kept={popover} />);
      expect(setOpen).to.have.been.calledOnceWithExactly(false);
    });
  });
});
