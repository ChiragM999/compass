'use strict';
const { expect } = require('chai');
const DBErrorStore = require('../src/stores/dberror-store');

describe('DBErrorStore', function () {
  const PollState = require('../src/stores/poll-state');

  it('keeps polling when killOp fails', function () {
    DBErrorStore.dbError({ op: 'killOp', error: new Error('kill failed') });
    const polling = new PollState();
    expect(polling.start()).to.equal(true);
    DBErrorStore.restart();
  });

  it('backs off only the poll that failed', function () {
    const failedPoll = new PollState();
    const healthyPoll = new PollState();
    expect(failedPoll.start()).to.equal(true);
    failedPoll.finish(new Error('temporarily unavailable'));
    expect(failedPoll.start()).to.equal(false);
    expect(healthyPoll.start()).to.equal(true);
  });
});
