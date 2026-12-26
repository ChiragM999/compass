export class QueryTooLargeError extends Error {
  constructor() {
    super('The query is too large to keep.');
    this.name = 'QueryTooLargeError';
  }
}
