import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  CountValuesPanel,
  type CountValuesRequest,
  useCountValues,
} from './count-values-panel';

const result: Awaited<ReturnType<CountValuesRequest['run']>> = {
  buckets: [{ type: 'string', value: 'open', count: 8n }],
  total: 10n,
  missing: 1n,
  null: 1n,
  skipped: 0n,
  capped: false,
};

function Harness({
  run,
  scope = 1,
  maxTimeMS,
  onFilterValue,
}: {
  run: CountValuesRequest['run'];
  scope?: number;
  maxTimeMS?: number;
  onFilterValue?: React.ComponentProps<
    typeof CountValuesPanel
  >['onFilterValue'];
}) {
  const controller = useCountValues(scope, true);
  return (
    <>
      <button
        onClick={() =>
          controller.start({
            namespace: 'demo.parcels',
            field: 'status',
            appliedFilter: '{"active":true}',
            maxTimeMS,
            run,
          })
        }
      >
        Count values
      </button>
      {controller.session && (
        <CountValuesPanel
          {...controller}
          session={controller.session}
          draftChanged
          canFilterValue={() => true}
          onFilterValue={onFilterValue}
        />
      )}
    </>
  );
}

describe('Count values panel', function () {
  afterEach(cleanup);

  it('shows typed counts and requires a separate confirmation for all matches', async function () {
    const run = sinon.stub().resolves(result);
    const partialResult = {
      ...result,
      total: 2000n,
      buckets: [{ ...result.buckets[0], count: 1600n }],
    };
    run.onFirstCall().resolves(partialResult);
    const onFilterValue = sinon.spy();
    render(
      <Harness run={run} maxTimeMS={3000} onFilterValue={onFilterValue} />
    );
    expect(run.callCount).to.equal(0);
    fireEvent.click(screen.getByRole('button', { name: 'Count values' }));
    await screen.findByText('80%');
    expect(run.firstCall.args[0]).to.include({
      mode: 'first',
      maxTimeMS: 3000,
    });
    expect(screen.getByText(/Draft changes excluded/)).to.exist;
    expect(screen.getByText('missing')).to.exist;
    expect(screen.queryByText('other values')).to.equal(null);
    expect(screen.getByRole('button', { name: /Add .* to filter/ }))
      .to.have.attribute('aria-describedby')
      .that.satisfies(
        (ids: string) =>
          ids
            .split(' ')
            .map((id) => document.getElementById(id)?.textContent)
            .join(' ') === '1,600 80%'
      );
    fireEvent.click(screen.getByRole('button', { name: /Add .* to filter/ }));
    expect(onFilterValue.firstCall.args).to.deep.equal([
      'status',
      partialResult.buckets[0],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Count all' }));
    expect(screen.getByText(/Stops after 3 seconds/)).to.exist;
    expect(run.callCount).to.equal(1);
    fireEvent.click(screen.getByRole('button', { name: 'Run count' }));
    await screen.findByText('all 10 documents');
    await screen.findByText('80%');
    expect(run.secondCall.args[0]).to.include({ mode: 'all', maxTimeMS: 3000 });
  });

  it('closes with Escape and returns focus to the opener', async function () {
    render(<Harness run={() => Promise.resolve(result)} />);
    const opener = screen.getByRole('button', { name: 'Count values' });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByText('80%');
    const panel = screen.getByRole('region', { name: 'Count values' });
    expect(document.activeElement).to.equal(panel);
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Count values' })).to.equal(
      null
    );
    expect(document.activeElement).to.equal(opener);
  });

  it('aborts on Stop and on page change and discards the old response', async function () {
    let resolve: (value: typeof result) => void = () => undefined;
    const signals: AbortSignal[] = [];
    const run: CountValuesRequest['run'] = ({ signal }) => {
      signals.push(signal);
      return new Promise((done) => {
        resolve = done;
      });
    };
    const { rerender } = render(<Harness run={run} />);
    const start = screen.getByRole('button', { name: 'Count values' });
    await act(async () => {
      fireEvent.click(start);
      await Promise.resolve();
    });
    screen.getByRole('button', { name: 'Stop' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(signals[0].aborted).to.equal(true);
    expect(screen.getByText('Count stopped.')).to.exist;
    expect(document.activeElement).to.equal(
      screen.getByRole('region', { name: 'Count values' })
    );
    await act(async () => {
      fireEvent.click(start);
      await Promise.resolve();
    });
    rerender(<Harness run={run} scope={2} />);
    expect(signals[1].aborted).to.equal(true);
    await act(async () => {
      resolve(result);
      await Promise.resolve();
    });
    expect(screen.queryByRole('region', { name: 'Count values' })).to.equal(
      null
    );
  });

  it('times out an unresponsive request and cancels it', async function () {
    const signals: AbortSignal[] = [];
    const run: CountValuesRequest['run'] = ({ signal }) => {
      signals.push(signal);
      return new Promise(() => undefined);
    };
    render(<Harness run={run} maxTimeMS={10} />);
    fireEvent.click(screen.getByRole('button', { name: 'Count values' }));
    await screen.findByText('Count timed out. Try a narrower filter.');
    expect(signals[0].aborted).to.equal(true);
  });

  it('names the type only where two values look the same', async function () {
    const run: CountValuesRequest['run'] = () =>
      Promise.resolve({
        ...result,
        buckets: [
          { type: 'int', value: 5, count: 4n },
          { type: 'double', value: 5, count: 3n },
          { type: 'int', value: 6, count: 1n },
        ],
      });
    render(<Harness run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Count values' }));
    await screen.findByText('40%');
    expect(
      screen
        .getAllByRole('button', { name: /Add .* to filter/ })
        .map((row) => row.querySelector('span')?.textContent)
    ).to.deep.equal(['5 int', '5 double', '6']);
  });

  it('says when nothing matches and offers no actions', async function () {
    const run: CountValuesRequest['run'] = () =>
      Promise.resolve({
        ...result,
        buckets: [],
        total: 0n,
        missing: 0n,
        null: 0n,
      });
    render(<Harness run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Count values' }));
    await screen.findByText('No matching documents.');
    expect(screen.queryByRole('button', { name: 'Copy' })).to.equal(null);
  });

  it('uses a short error when a request fails', async function () {
    const run: CountValuesRequest['run'] = () =>
      Promise.reject({ code: 13, message: 'private filter' });
    render(<Harness run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Count values' }));
    await screen.findByText('You don’t have permission to count these values.');
    expect(screen.queryByText('private filter')).to.equal(null);
  });
});
