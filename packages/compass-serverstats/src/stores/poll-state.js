// How long an answer waits for the other ones of the same second
const MAX_WAIT = 250;

let running = 0;
let waiting = [];
let timeout;

function release() {
  clearTimeout(timeout);
  timeout = undefined;
  const resolvers = waiting;
  waiting = [];
  resolvers.forEach((resolve) => resolve());
}

class PollState {
  inFlight = false;
  retryAt = 0;
  retryDelay = 0;

  start() {
    if (this.inFlight || performance.now() < this.retryAt) {
      return false;
    }
    this.inFlight = true;
    running++;
    return true;
  }

  /**
   * The three polls of a second start together. Resolves when all of them have
   * answered, so that the page is drawn once and not after each answer.
   */
  finish(error) {
    this.inFlight = false;
    running--;
    if (error?.code === 13) {
      this.retryAt = Infinity;
    } else if (error) {
      this.retryDelay = Math.min(this.retryDelay * 2 || 5000, 30000);
      this.retryAt = performance.now() + this.retryDelay;
    } else {
      this.retryAt = 0;
      this.retryDelay = 0;
    }
    return new Promise((resolve) => {
      waiting.push(resolve);
      if (running === 0) {
        release();
      } else {
        timeout ??= setTimeout(release, MAX_WAIT);
      }
    });
  }
}

module.exports = PollState;
