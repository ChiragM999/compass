'use strict';
// Small fixes to dependencies at build time. Fails when the text is not there
// exactly once, so that an update of the dependency is noticed.
module.exports = function replaceText(source) {
  const { from, to, replacements = [[from, to]] } = this.getOptions();
  return replacements.reduce((result, [from, to]) => {
    const parts = result.split(from);
    if (parts.length !== 2) {
      throw new Error(
        `Found "${from}" ${parts.length - 1} times in ${this.resourcePath}`
      );
    }
    return parts.join(to);
  }, source);
};
