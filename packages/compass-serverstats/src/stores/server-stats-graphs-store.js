'use strict';
const Reflux = require('reflux');
const Actions = require('../actions');
const PollState = require('./poll-state');
const { notifyWarningsChanged } = require('./warning-changes');

// const debug = require('debug')('mongodb-compass:server-stats:graphs-store');

/**
 * @type {Reflux.Store & {isMongos?: boolean, onActivated(ds: import('@mongodb-js/mongodb-data-service').DataService)}}
 */
const ServerStatsStore = Reflux.createStore({
  init: function () {
    this.restart();
    this.listenTo(Actions.serverStats, this.serverStats);
    this.listenTo(Actions.restart, this.restart);
    this.listenTo(Actions.pause, this.pause);
  },

  onActivated: function (ds) {
    this.dataService = ds;
    this.isMongos = ds.isMongos();
    this.isWritable = ds.isWritable();
    notifyWarningsChanged();
  },

  restart: function () {
    this.poll = new PollState();
    this.error = null;
    this.isPaused = false;
  },

  serverStats: async function () {
    if (!this.dataService || !this.poll.start()) {
      return;
    }
    const { dataService, poll } = this;
    let error = null;
    let doc;
    try {
      doc = await dataService.serverStatus();
    } catch (err) {
      error = err;
    }
    await poll.finish(error);
    // The workspace can restart while a poll is still running.
    if (dataService !== this.dataService || poll !== this.poll) {
      return;
    }
    if (error === null && this.error !== null) {
      // Trigger error removal
      Actions.dbError({ op: 'serverStatus', error: null });
    } else if (error !== null) {
      Actions.dbError({ op: 'serverStatus', error: error });
    }
    const isMongos = dataService.isMongos();
    if (this.isMongos !== isMongos) {
      this.isMongos = isMongos;
      notifyWarningsChanged();
    }
    this.error = error;
    this.trigger(error, doc, this.isPaused);
  },

  pause: function () {
    this.isPaused = !this.isPaused;
  },
});

module.exports = ServerStatsStore;
