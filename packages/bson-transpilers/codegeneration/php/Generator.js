'use strict';
/*
 * Class for handling edge cases for php code generation. Defines "emit" methods.
 */
const PHPUtils = require('./PHPUtils');

module.exports = (Visitor) =>
  class Generator extends Visitor {
    constructor() {
      super();

      // Common functions used by templates
      this.state.utils = new PHPUtils();
    }

    emit_string(ctx) {
      return this.emitEscapedString(ctx, (value) =>
        value.replace(/\\(?:\\|b|f|u[\da-f]{4})|\$/g, (escape) => {
          if (escape === '\\b') return '\\x08';
          if (escape === '\\f') return '\\f';
          if (escape.startsWith('\\u')) return `\\u{${escape.slice(2)}}`;
          if (escape === '$') return '\\$';
          return escape;
        })
      );
    }
  };
