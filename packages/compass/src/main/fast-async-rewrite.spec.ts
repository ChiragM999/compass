import { expect } from 'chai';
import { fastAsyncRewrite } from '../../shell-worker/fast-async-rewrite';

describe('fastAsyncRewrite', function () {
  it('leaves a for loop that starts with an "in" expression to Babel', function () {
    expect(fastAsyncRewrite('for (let i = ("a" in b); i; ) break;')).to.equal(
      undefined
    );
    expect(fastAsyncRewrite('for (("a" in b); ; ) break;')).to.equal(undefined);
    expect(fastAsyncRewrite('for (let i = 0; "a" in b; i++) break;')).to.be.a(
      'string'
    );
  });
});
