'use strict';
/* eslint complexity: 0 */
const vm = require('node:vm');
const bson = require('bson');
const {
  BsonTranspilersRuntimeError,
  BsonTranspilersArgumentError,
} = require('../../helper/error');

/**
 * This is a visitor for the shell syntax. It inherits from the javascript visitor
 * directly.
 *
 * @param {JavascriptVisitor} JavascriptVisitor - The javascript input-language
 * specific visitor.
 * @return {Visitor} - Input-language specific visitor.
 */
module.exports = (JavascriptVisitor) =>
  class Visitor extends JavascriptVisitor {
    constructor() {
      super();
    }

    processNumberLong(ctx) {
      return this.generateNumericClass(ctx);
    }
    executeJavascript(input) {
      const sandbox = {
        RegExp: RegExp,
        DBRef: bson.DBRef,
        Map: bson.Map,
        MaxKey: bson.MaxKey,
        MinKey: bson.MinKey,
        ObjectId: bson.ObjectId,
        BSONSymbol: bson.BSONSymbol,
        Timestamp: bson.Timestamp,
        Decimal128: bson.Decimal128,
        Long: bson.Long,
        Int32: bson.Int32,
        Double: bson.Double,
        Code: function (c, s) {
          return new bson.Code(c, s);
        },
        NumberDecimal: function (s) {
          if (s === undefined) {
            s = '0';
          }
          return bson.Decimal128.fromString(s.toString());
        },
        NumberInt: function (s) {
          return parseInt(s, 10);
        },
        NumberLong: function (v) {
          if (v === undefined) {
            v = 0;
          }
          return bson.Long.fromNumber(v);
        },
        ISODate: function (s) {
          return new Date(s);
        },
        Date: function (s) {
          const args = Array.from(arguments);

          if (args.length === 1) {
            return new Date(s);
          }

          return new Date(Date.UTC(...args));
        },
        Buffer: Buffer,
        __result: {},
      };
      const res = vm.runInContext(
        '__result = ' + input,
        vm.createContext(sandbox)
      );
      return res;
    }

    processTimestamp(ctx) {
      const args = this.getArguments(ctx);
      const object = args.length === 1 && this.getObject(args[0]);
      const symbol = this.Symbols.Timestamp;
      ctx.type = this.Types.Timestamp;
      if (!object) {
        const values = this.checkArguments(symbol.args, args, 'Timestamp');
        return this.returnTimestamp(ctx, symbol, values);
      }
      const values = new Map();
      for (const entry of this.getKeyValueList(object)) {
        const key = this.getKeyStr(entry);
        const value = Number(this.getValue(entry).getText());
        if (
          !['t', 'i'].includes(key) ||
          values.has(key) ||
          !Number.isInteger(value) ||
          value < 0 ||
          value > 0xffffffff
        ) {
          throw new BsonTranspilersArgumentError(
            'Expected Timestamp({ t, i }) with unsigned 32-bit integers'
          );
        }
        values.set(key, value);
      }
      if (values.size !== 2) {
        throw new BsonTranspilersArgumentError(
          'Timestamp requires both t and i'
        );
      }
      return this.returnTimestamp(ctx, symbol, [
        values.get('t'),
        values.get('i'),
      ]);
    }

    returnTimestamp(ctx, symbol, values) {
      return this.generateCall(
        ctx,
        symbol,
        values,
        'Timestamp',
        `(${values.join(', ')})`
      );
    }

    processBinData(ctx) {
      return this.processBinaryLiteral(ctx, 'BinData');
    }

    processHexData(ctx) {
      return this.processBinaryLiteral(ctx, 'HexData');
    }

    processUUID(ctx) {
      if (this.getArguments(ctx).length > 0) {
        return this.processBinaryLiteral(ctx, 'UUID');
      }
      ctx.type = this.Types.BinData;
      this.requiredImports[115] = true;
      return this.generateCall(
        ctx,
        this.Symbols.UUID,
        [null],
        '',
        '',
        true,
        true
      );
    }

    processBinaryLiteral(ctx, name) {
      const symbol = this.Symbols[name];
      const args = this.getArguments(ctx);
      this.checkArguments(symbol.args, args, name);
      const encoded = args[args.length - 1].getText();
      const text = encoded.slice(1, -1);
      if (!/^(['"])[a-z\d+\/_=-]*\1$/i.test(encoded)) {
        throw new BsonTranspilersArgumentError(
          `${name} requires a binary string literal`
        );
      }
      const subtype = name === 'UUID' ? 4 : Number(args[0].getText());
      if (!Number.isInteger(subtype) || subtype < 0 || subtype > 255) {
        throw new BsonTranspilersArgumentError(
          'Binary subtype must be an integer between 0 and 255'
        );
      }

      let binary;
      try {
        if (name === 'UUID') {
          binary = new bson.UUID(text);
        } else if (name === 'HexData') {
          if (!/^(?:[\da-f]{2})*$/i.test(text)) {
            throw new Error('Expected hexadecimal byte pairs');
          }
          binary = bson.Binary.createFromHexString(text, subtype);
        } else {
          binary = bson.Binary.createFromBase64(text, subtype);
        }
      } catch (error) {
        throw new BsonTranspilersArgumentError(error.message);
      }
      ctx.type = this.Types.BinData;
      return this.generateCall(ctx, symbol, [binary], '', '', true, true);
    }

    /**
     * Needs preprocessing because must be executed in javascript.
     *
     * @param {FuncCallExpressionContext} ctx
     * @return {String}
     */
    processNumberDecimal(ctx) {
      ctx.type = this.Types.NumberDecimal;
      const symbolType = this.Symbols.NumberDecimal;
      let decstr;
      try {
        decstr = this.executeJavascript(`new ${ctx.getText()}`).toString();
      } catch (error) {
        throw new BsonTranspilersRuntimeError(error.message);
      }
      if ('emitNumberDecimal' in this) {
        return this.emitNumberDecimal(ctx, decstr);
      }
      const lhs = symbolType.template
        ? symbolType.template()
        : this.returnFunctionCallLhs(symbolType.code, 'NumberDecimal');

      const res = this.returnFunctionCallLhsRhs(lhs, [decstr], symbolType, lhs);

      return this.Syntax.new.template
        ? this.Syntax.new.template(res, false, ctx.type.code)
        : this.returnFunctionCallLhsRhs(lhs, [decstr], symbolType, lhs);
    }

    /**
     * Needs preprocessing because ISODate is treated exactly like Date, but always
     * is invoked as an object.
     *
     * @param {FuncCallExpressionContext} ctx
     * @return {String}
     */
    processISODate(ctx) {
      ctx.wasNew = true;
      return this.processDate(ctx);
    }

    /**
     * Also accepts no arguments.
     *
     * @param {FuncCallExpressionContext} ctx
     * @return {String}
     */
    processCode(ctx) {
      ctx.type = this.Types.Code;
      const symbolType = this.Symbols.Code;
      const lhs = symbolType.template
        ? symbolType.template()
        : this.returnFunctionCallLhs(symbolType.code, 'Code');

      if (this.getArguments(ctx).length === 0) {
        const code = this.returnFunctionCallLhsRhs(lhs, [], symbolType, lhs);
        return this.Syntax.new.template
          ? this.Syntax.new.template(code, false, ctx.type.code)
          : code;
      }

      return this.generateBSONCode(ctx, ctx.type, symbolType, true);
    }
  };
