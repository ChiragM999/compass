import { expect } from 'chai';
import sinon from 'sinon';
import { updateQueryHistoryFiles } from './query-history-preferences';

describe('updateQueryHistoryFiles', function () {
  it('does not fail saved settings when the history cannot be trimmed', async function () {
    const trim = sinon.stub().rejects(new Error('Failed to trim'));
    const refresh = sinon.stub().rejects(new Error('Failed to refresh'));
    const history = { trim, refresh };
    await updateQueryHistoryFiles(
      history,
      { queryHistoryLimit: 100 },
      500,
      100
    );
    await updateQueryHistoryFiles(
      history,
      { enableQueryHistory: false },
      500,
      500
    );
    expect(trim).to.have.been.calledOnce;
    expect(refresh).to.have.been.calledOnce;
  });

  it('trims only for a lower limit', async function () {
    const trim = sinon.stub().resolves();
    const refresh = sinon.stub().resolves();
    await updateQueryHistoryFiles(
      { trim, refresh },
      { queryHistoryLimit: 1_000 },
      500,
      1_000
    );
    expect(trim).not.to.have.been.called;
    expect(refresh).not.to.have.been.called;
  });
});
