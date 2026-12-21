'use strict';
/*
 * Class for handling edge cases for ruby code generation. Defines "emit" methods.
 */
module.exports = (Visitor) =>
  class Generator extends Visitor {
    emit_string(ctx) {
      return this.emitEscapedString(ctx, (value) =>
        value.replace(/#(?=[{@$])/g, '\\#')
      );
    }
  };
