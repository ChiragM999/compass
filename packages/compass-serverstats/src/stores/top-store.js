'use strict';
const Reflux = require('reflux');
const toNS = require('@mongodb-js/mongodb-ns');
const { round, isEmpty } = require('lodash');

const debug = require('debug')('mongodb-compass:server-stats:top-store');
const Actions = require('../actions');
const PollState = require('./poll-state');
const { notifyWarningsChanged } = require('./warning-changes');

const MIN_ROWS = 50;

/* eslint complexity:0 */

/**
 * This store listens to the
 * 'topComplete' action, fetches the top data, and
 * triggers with the result of the command.
 *
 * @type {Reflux.Store & {topUnableToRetrieveSomeCollections: boolean, onActivated(ds: import('@mongodb-js/mongodb-data-service').DataService, instance: import('@mongodb-js/compass-app-stores/provider').MongoDBInstance)}}
 */
const TopStore = Reflux.createStore({
  /**
   * Initializing the store should set up the listener for
   * the 'topComplete' command.
   */
  init: function () {
    this.restart();
    this.listenTo(Actions.top, this.topDelta);
    this.listenTo(Actions.pause, this.pause);
    this.listenTo(Actions.restart, this.restart);
    this.listenTo(Actions.mouseOver, this.mouseOver);
    this.listenTo(Actions.mouseOut, this.mouseOut);
  },

  onActivated: function (ds, instance) {
    this.dataService = ds;
    this.topUnableToRetrieveSomeCollections = false;
    notifyWarningsChanged();
    this.mongoDBInstance = instance;
  },

  restart: function () {
    this.poll = new PollState();
    this.allOps = [];
    this.errored = [];
    this.isPaused = false;
    this.endPause = 0;
    this.overlayIndex = 0;
    this.inOverlay = false;
    this.xLength = 60;
    this.starting = true;
    this.t1s = {};
    this.sampledAt = 0;
    this.disableTop = false;
    this.topUnableToRetrieveSomeCollections = false;
    notifyWarningsChanged();
  },

  pause: function () {
    this.endPause = this.allOps.length;
    this.isPaused = !this.isPaused;
  },

  mouseOver: function (index) {
    const startPause = Math.max(this.endPause - this.xLength, 0);
    const visOps = this.allOps.slice(startPause, this.endPause);
    const visErrors = this.errored.slice(startPause, this.endPause);
    if (index >= visOps.length) {
      index = visOps.length - 1;
    }
    this.overlayIndex = index;
    this.inOverlay = true;
    const data = visOps.length === 0 ? [] : visOps[this.overlayIndex];
    this.trigger(visErrors[this.overlayIndex], data);
  },

  mouseOut: function () {
    this.inOverlay = false;
    const startPause = Math.max(this.endPause - this.xLength, 0);
    const visOps = this.allOps.slice(startPause, this.endPause);
    const visErrors = this.errored.slice(startPause, this.endPause);
    const data = visOps.length === 0 ? [] : visOps[visOps.length - 1];
    this.trigger(visErrors[this.overlayIndex], data);
  },

  // Calculate list as current hottest collection (like Cloud and system top)
  topDelta: async function () {
    // early return in mongos since top command is not available
    if (this.dataService?.isMongos()) {
      return;
    }

    if (!this.dataService || !this.poll.start()) {
      return;
    }

    const { dataService, poll } = this;
    let error = null;
    let response;

    try {
      response = await (dataService.topForCharts?.() ?? dataService.top());
    } catch (err) {
      error = err;
    }
    const now = performance.now();
    await poll.finish(error);
    // The workspace can restart while a poll is still running.
    if (dataService !== this.dataService || poll !== this.poll) {
      return;
    }

    // Trigger error banner changes
    if (
      error === null &&
      this.errored.length > 0 &&
      this.errored[this.errored.length - 1] !== null
    ) {
      // Trigger error removal
      Actions.dbError({ op: 'top', error: null });
    } else if (error !== null) {
      Actions.dbError({ op: 'top', error: error });
    }
    this.errored.push(error);
    // Update op list if error
    if (error !== null || this.starting) {
      this.allOps.push([]);
    }

    // Update op list if no error
    let totals = [];
    if (error === null) {
      // If response is empty, send empty list
      const times = response?.times;
      const doc = times ?? response?.totals ?? {};
      const numCores = this.mongoDBInstance.host.cpu_cores;
      // Microseconds since the last sample. Polling can pause while the window is hidden
      const cadence = (now - this.sampledAt) * 1000;
      this.sampledAt = now;
      let incomplete = false;
      const t2s = {};
      for (let collname in doc) {
        // eslint-disable-line prefer-const
        // Ignore special collections
        if (
          !Object.prototype.hasOwnProperty.call(doc, collname) ||
          collname === 'note' ||
          toNS(collname).specialish
        ) {
          continue;
        }

        const value = doc[collname];

        // Information regarding collections with queryable encryption is not available COMPASS-6593
        if (times ? value === null : isEmpty(value)) {
          incomplete = true;
          continue;
        }

        if (times) {
          const [loadPercentRead, loadPercentWrite, loadPercent] = value;
          t2s[collname] = { loadPercentRead, loadPercentWrite, loadPercent };
          continue;
        }

        if (
          !('readLock' in value) ||
          !('writeLock' in value) ||
          !('total' in value)
        ) {
          debug('Error: top response from DB missing fields', value);
        }
        t2s[collname] = {
          loadPercentRead: value.readLock.time,
          loadPercentWrite: value.writeLock.time,
          loadPercent: value.total.time,
        };
      }
      if (incomplete && !this.topUnableToRetrieveSomeCollections) {
        this.topUnableToRetrieveSomeCollections = true;
        notifyWarningsChanged();
      }
      // Must skip first data point in order to show deltas.
      if (this.starting) {
        this.t1s = t2s;
        this.starting = false;
        return;
      }
      // Calculate system load per collection
      for (let collname in t2s) {
        // eslint-disable-line prefer-const
        if (!Object.prototype.hasOwnProperty.call(t2s, collname)) {
          continue;
        }
        const t1 =
          collname in this.t1s
            ? this.t1s[collname]
            : { loadPercent: 0, loadPercentRead: 0, loadPercentWrite: 0 };
        const t2 = t2s[collname];

        const tDelta = t2.loadPercent - t1.loadPercent;

        const loadWrite =
          tDelta === 0
            ? 0
            : round(
                ((t2.loadPercentWrite - t1.loadPercentWrite) / tDelta) * 100,
                0
              );
        const loadRead =
          tDelta === 0
            ? 0
            : round(
                ((t2.loadPercentRead - t1.loadPercentRead) / tDelta) * 100,
                0
              );

        totals.push({
          collectionName: collname,
          loadPercent: round((tDelta * 100) / (cadence * numCores), 2), // System load.
          loadPercentRead: loadRead,
          loadPercentWrite: loadWrite,
        });
      }
      this.t1s = t2s;
      // Sort
      totals.sort(function (a, b) {
        const f = b.loadPercent < a.loadPercent ? -1 : 0;
        return a.loadPercent < b.loadPercent ? 1 : f;
      });
      // The list draws every row again with each sample, and 120 samples are
      // kept. Idle collections of a large server add nothing to it
      const firstIdle = totals.findIndex((row) => row.loadPercent <= 0);
      if (firstIdle !== -1) {
        totals = totals.slice(0, Math.max(firstIdle, MIN_ROWS));
      }
      // Add current state to all
      this.allOps.push(totals);
    }
    if (this.isPaused) {
      totals = this.allOps[this.endPause];
      error = this.errored[this.endPause];
    } else {
      // Only the last xLength samples are ever shown. Not trimmed while paused,
      // because endPause is an index into these lists
      if (this.allOps.length > this.xLength * 2) {
        this.allOps = this.allOps.slice(-this.xLength);
        this.errored = this.errored.slice(-this.xLength);
      }
      this.endPause = this.allOps.length;
    }
    // This handled by mouseover function completely
    if (this.inOverlay) {
      return;
    }
    this.trigger(error, totals);
  },
});

module.exports = TopStore;
