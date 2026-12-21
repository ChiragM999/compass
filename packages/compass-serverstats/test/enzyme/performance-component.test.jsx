const chai = require('chai');

const expect = chai.expect;
const React = require('react');
const {
  act,
  cleanup,
  render,
  renderWithActiveConnection,
  screen,
} = require('@mongodb-js/testing-library-compass');
const Actions = require('../../src/actions');
const ServerStatsStore = require('../../src/stores/server-stats-graphs-store');
const TopStore = require('../../src/stores/top-store');
const { PerformanceComponent } = require('../../src/components/');

const {
  ServerStatsPluginTitleComponent,
} = require('../../src/plugin-tab-title');

describe('rtss', function () {
  it('requests every performance sample on mount before the first interval', async function () {
    const visibility = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    });
    const polls = [];
    const listeners = ['serverStats', 'top', 'currentOp'].map((name) =>
      Actions[name].listen(() => polls.push(name))
    );
    try {
      render(<PerformanceComponent />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(polls).to.have.members(['serverStats', 'top', 'currentOp']);
    } finally {
      listeners.forEach((unsubscribe) => unsubscribe());
      cleanup();
      if (visibility) {
        Object.defineProperty(document, 'hidden', visibility);
      } else {
        delete document.hidden;
      }
    }
  });

  it('renames the mounted Performance tab when the connection is saved', async function () {
    const info = {
      id: 'lab',
      favorite: { name: 'Before' },
      savedConnectionType: 'favorite',
      connectionOptions: { connectionString: 'mongodb://127.0.0.1:27177' },
    };
    const noop = () => {};
    const { connectionsStore } = await renderWithActiveConnection(
      <ServerStatsPluginTitleComponent
        isSelected
        isDragging={false}
        tabContentId="performance"
        onClose={noop}
        onCloseAllOthers={noop}
        onSelect={noop}
        onDuplicate={noop}
      />,
      info
    );
    const tab = screen.getByTestId('workspace-tab-button');
    expect(tab.textContent).to.contain('Performance: Before');
    await act(async () => {
      await connectionsStore.actions.saveEditedConnection({
        ...info,
        favorite: { name: 'After' },
      });
    });
    expect(tab.textContent).to.contain('Performance: After');
  });

  describe('warning updates', function () {
    const server = (router) => ({
      isMongos: () => router,
      isWritable: () => true,
    });

    afterEach(function () {
      cleanup();
      ServerStatsStore.isMongos = false;
      ServerStatsStore.dataService = null;
      TopStore.dataService = null;
      TopStore.restart();
    });

    it('updates the router warning immediately on activation', function () {
      render(<PerformanceComponent />);
      const warning = /Top command is not available/;
      expect(screen.queryByText(warning)).not.to.exist;
      act(() => ServerStatsStore.onActivated(server(true)));
      expect(screen.queryByText(warning)).to.exist;
      act(() => ServerStatsStore.onActivated(server(false)));
      expect(screen.queryByText(warning)).not.to.exist;
    });

    it('keeps a partial-sample warning until activation even after a complete sample', async function () {
      TopStore.restart();
      let times = {};
      TopStore.onActivated(
        { ...server(false), topForCharts: () => ({ times }) },
        { host: { cpu_cores: 1 } }
      );
      render(<PerformanceComponent />);
      const warning = /incomplete data being displayed/;
      await act(async () => {
        await TopStore.topDelta();
      });
      expect(screen.queryByText(warning)).not.to.exist;
      times = { 'lab.items': null };
      await act(async () => {
        await TopStore.topDelta();
      });
      expect(screen.queryByText(warning)).to.exist;
      times = {};
      await act(async () => {
        await TopStore.topDelta();
      });
      expect(screen.queryByText(warning)).to.exist;
      act(() =>
        TopStore.onActivated(server(false), { host: { cpu_cores: 1 } })
      );
      expect(screen.queryByText(warning)).not.to.exist;
    });

    it('updates the incomplete data warning after a partial sample', async function () {
      TopStore.restart();
      TopStore.onActivated(
        {
          ...server(false),
          topForCharts: () => ({ times: { 'lab.items': null } }),
        },
        { host: { cpu_cores: 1 } }
      );
      render(<PerformanceComponent />);
      const warning = /incomplete data being displayed/;
      expect(screen.queryByText(warning)).not.to.exist;
      await act(async () => {
        await TopStore.topDelta();
      });
      expect(screen.queryByText(warning)).to.exist;
      act(() => TopStore.restart());
      expect(screen.queryByText(warning)).not.to.exist;
    });
  });

  context('when connected to a mongos', function () {
    beforeEach(function () {
      ServerStatsStore.isMongos = true;
      render(<PerformanceComponent />);
    });

    afterEach(function () {
      ServerStatsStore.isMongos = false;
    });

    it('displays the top not available in mongos message', function () {
      expect(
        screen.getByText(
          'Top command is not available for mongos, some charts may not show any data.'
        )
      ).to.exist;
    });
  });

  context(
    'when top is unable to retrieve information about some collections',
    function () {
      beforeEach(function () {
        TopStore.topUnableToRetrieveSomeCollections = true;
        render(<PerformanceComponent />);
      });

      afterEach(function () {
        TopStore.topUnableToRetrieveSomeCollections = false;
      });

      it('displays a warning message', function () {
        expect(
          screen.getByText(
            'Top command is unable to retrieve information about certain collections, resulting in incomplete data being displayed on the charts.'
          )
        ).to.exist;
      });
    }
  );
});
