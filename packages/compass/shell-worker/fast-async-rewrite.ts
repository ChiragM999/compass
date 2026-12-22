// Rewrites typed shell code the way @mongosh/async-rewriter2 does, without Babel.
// The output has the same syntax tree as Babel's for everything accepted here,
// only the numbering of the generated names differs. Code with a construct that
// is not covered returns undefined and goes to the Babel rewriter.
import { parse } from 'acorn';
import type {
  ArrowFunctionExpression,
  BlockStatement,
  CatchClause,
  Expression,
  ForInStatement,
  ForOfStatement,
  FunctionDeclaration,
  FunctionExpression,
  Node,
  ObjectPattern,
  Pattern,
  Program,
  SpreadElement,
  Statement,
  Super,
  TryStatement,
  VariableDeclaration,
  VariableDeclarator,
} from 'acorn';

// What Babel's scope tracker treats as always bound
const ALWAYS_BOUND = new Set(
  (
    'arguments decodeURI decodeURIComponent encodeURI encodeURIComponent escape eval ' +
    'globalThis isFinite isNaN parseFloat parseInt undefined unescape AggregateError ' +
    'Array ArrayBuffer Atomics BigInt BigInt64Array BigUint64Array Boolean DataView ' +
    'Date Error EvalError FinalizationRegistry Float16Array Float32Array Float64Array ' +
    'Function Infinity Int16Array Int32Array Int8Array Intl Iterator JSON Map Math NaN ' +
    'Number Object Promise Proxy RangeError ReferenceError Reflect RegExp Set ' +
    'SharedArrayBuffer String Symbol SyntaxError TypeError Uint16Array Uint32Array ' +
    'Uint8Array Uint8ClampedArray URIError WeakMap WeakRef WeakSet'
  ).split(' ')
);

// Babel picks another name when the code already uses one of these; rare enough
// to leave to Babel
const GENERATED_NAME =
  /^_(?:cr|v|ex|msp|isp|aaitsi|ansp|sp|sai|de|fs|srv|arv|err|isCatchable|innerExc|i|ii|isai|it)\d*$/;

const UNKNOWN_FUNCTION = 'function () { [unknown code] }';
const UNCATCHABLE = "Symbol.for('@@mongosh.uncatchable')";

class Unsupported extends Error {}

type Scope = {
  names: Set<string>;
  parent?: Scope; // Scope that functions written directly in this one's expressions see instead
  functions?: Scope;
};

type Helpers = {
  ex: string;
  msp: string;
  isp: string;
  aaitsi: string;
  sp: string;
  sai: string;
  de: string;
};

type Context = {
  // 'inner': body of a function that may turn out to be asynchronous,
  // 'async': body of a function declared async
  mode: 'inner' | 'async';
  helpers: Helpers;
  state: { fs: string; srv: string };
  // Outside every function of the typed code
  top: boolean;
  insideWrappedForOf: boolean;
  scope: Scope;
  // Inside code that Babel copied without its position
  synthetic?: boolean;
};

// A declarator as Babel leaves it after taking a pattern apart
type PlainDeclarator = { name: string; init?: (c: Context) => string };

type AnyFunction =
  FunctionDeclaration | FunctionExpression | ArrowFunctionExpression;

function limitLength(input: string): string {
  if (input.length <= 25) return input;
  return input.slice(0, 14) + ' ... ' + input.slice(input.length - 6);
}

// The marks let the shell cut the generated code out of error messages again
function marked(text: string): string {
  return JSON.stringify(`\ufeff${text}\ufeff`).replaceAll('\ufeff', '\\uFEFF');
}

// From the first `?.` of a chain on, Babel has other node types
function inOptionalPart(node: Expression | Super): boolean {
  if (node.type === 'CallExpression')
    return node.optional || inOptionalPart(node.callee);
  if (node.type === 'MemberExpression')
    return node.optional || inOptionalPart(node.object);
  return false;
}

function isBound(name: string, scope: Scope | undefined): boolean {
  for (let s = scope; s; s = s.parent) if (s.names.has(name)) return true;
  return ALWAYS_BOUND.has(name);
}

type Temporaries = {
  // The name Babel gives the value an object pattern reads from, per pattern
  names: Map<object, string>;
  used: Set<string>;
};

function isNode(value: unknown): value is { type: string } & object {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string'
  );
}

// Babel names a temporary after the expression it holds
function containsFunction(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(containsFunction);
  if (!isNode(node)) return false;
  return (
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    Object.values(node).some(containsFunction)
  );
}

function namesIn(node: unknown, into: Set<string>) {
  if (Array.isArray(node)) for (const item of node) namesIn(item, into);
  if (!isNode(node)) return;
  if (
    node.type === 'Identifier' &&
    'name' in node &&
    typeof node.name === 'string'
  )
    into.add(node.name);
  for (const value of Object.values(node)) namesIn(value, into);
}

// `this`, `arguments`, `new.target` or `super` anywhere inside
function usesOwnContext(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(usesOwnContext);
  if (!isNode(node)) return false;
  return (
    node.type === 'ThisExpression' ||
    node.type === 'Super' ||
    node.type === 'MetaProperty' ||
    (node.type === 'Identifier' &&
      'name' in node &&
      node.name === 'arguments') ||
    Object.values(node).some(usesOwnContext)
  );
}

// Babel reads a single property straight from `a.b`, without a temporary
function readDirectly(pattern: unknown, init: unknown): boolean {
  return (
    isNode(init) &&
    init.type === 'MemberExpression' &&
    isNode(pattern) &&
    'properties' in pattern &&
    Array.isArray(pattern.properties) &&
    pattern.properties.length === 1
  );
}

function nameParts(node: unknown, parts: string[]): boolean {
  if (!isNode(node)) return false;
  if (node.type === 'Identifier' && 'name' in node) {
    if (typeof node.name !== 'string') return false;
    parts.push(node.name);
    return true;
  }
  if (
    node.type === 'MemberExpression' &&
    'object' in node &&
    'property' in node &&
    'computed' in node
  )
    return (
      !node.computed &&
      nameParts(node.object, parts) &&
      nameParts(node.property, parts)
    );
  if (
    (node.type === 'CallExpression' || node.type === 'NewExpression') &&
    'callee' in node
  )
    return nameParts(node.callee, parts);
  if (node.type === 'AwaitExpression' && 'argument' in node) {
    parts.push('await');
    return nameParts(node.argument, parts);
  }
  if (node.type === 'ChainExpression' && 'expression' in node)
    return nameParts(node.expression, parts);
  return false;
}

// The names must be the ones Babel picks: at the top level they become global
// variables. Babel hands them out in the order of the code.
function planTemporaries(ast: Program): Temporaries | undefined {
  const all = new Set<string>();
  const used = new Set<string>();
  const names = new Map<object, string>();
  let clash = false;
  const allocate = (pattern: object, base: string) => {
    const name = base.slice(0, 20).replace(/^_+/, '').replace(/\d+$/, '');
    if (!/^[A-Za-z$][A-Za-z0-9$_]*$/.test(name)) return;
    for (let i = 0; ; i++) {
      const suffix = i >= 11 ? i - 1 : i >= 9 ? i - 9 : i >= 1 ? i + 1 : '';
      const uid = `_${name}${suffix}`;
      if (used.has(uid)) continue;
      used.add(uid);
      names.set(pattern, uid);
      return;
    }
  };
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (!isNode(node)) return;
    if (node.type === 'Identifier' && 'name' in node) {
      if (typeof node.name === 'string') all.add(node.name);
      return;
    }
    if (node.type === 'VariableDeclarator' && 'id' in node && 'init' in node) {
      if (isNode(node.id) && node.id.type === 'ObjectPattern') {
        const parts: string[] = [];
        if (!readDirectly(node.id, node.init) && nameParts(node.init, parts))
          allocate(node.id, parts.join('$').replace(/^_/, '') || 'ref');
      }
    } else if ('params' in node && Array.isArray(node.params)) {
      for (const param of node.params)
        if (isNode(param) && param.type === 'ObjectPattern')
          allocate(param, 'ref');
    }
    for (const child of Object.values(node)) walk(child);
  };
  walk(ast);
  for (const name of used) if (all.has(name)) clash = true;
  // Babel would pick another number; rare enough to leave to Babel
  return clash ? undefined : { names, used };
}

class Rewriter {
  private readonly counters = new Map<string, number>();
  private readonly variables: string[] = [];
  private readonly functions: string[] = [];
  private readonly programScope: Scope = { names: new Set() };
  private lastWasWrapped = false;

  private readonly code: string;
  private readonly temporaries: Temporaries;

  constructor(code: string, temporaries: Temporaries) {
    this.code = code;
    this.temporaries = temporaries;
  }

  private uid(base: string): string {
    for (;;) {
      const n = (this.counters.get(base) ?? 0) + 1;
      this.counters.set(base, n);
      const name = n === 1 ? `_${base}` : `_${base}${n}`;
      if (!this.temporaries.used.has(name)) return name;
    }
  }

  // `rebuilt`: the declaration has a pattern. Babel then writes all of it anew
  // and copies the values without their position, so error messages and
  // toString() inside them show no source: functions are left to Babel
  private lowered(d: VariableDeclarator, rebuilt: boolean): PlainDeclarator[] {
    const { id, init } = d;
    if (rebuilt && containsFunction(init)) throw new Unsupported();
    const value = (c: Context) =>
      init ? this.grouped(init, rebuilt ? { ...c, synthetic: true } : c) : '';
    if (id.type === 'Identifier')
      return [{ name: this.name(id), init: init ? value : undefined }];
    if (id.type !== 'ObjectPattern' || !init) throw new Unsupported();
    if (readDirectly(id, init)) return this.patternParts(id, value);
    const temporary = this.temporaries.names.get(id);
    if (temporary === undefined) throw new Unsupported();
    return [
      {
        name: temporary,
        init: (c) => {
          // Babel reads straight from a value that cannot change
          if (
            init.type === 'ThisExpression' ||
            (init.type === 'Identifier' && isBound(init.name, c.scope))
          )
            throw new Unsupported();
          return value(c);
        },
      },
      ...this.patternParts(id, () => temporary),
    ];
  }

  // `{ a, b: c }` only: defaults, nesting, rest and computed keys go to Babel
  private patternParts(
    pattern: ObjectPattern,
    from: (c: Context) => string
  ): PlainDeclarator[] {
    if (pattern.properties.length === 0) throw new Unsupported();
    return pattern.properties.map((property) => {
      if (
        property.type !== 'Property' ||
        property.computed ||
        property.key.type !== 'Identifier'
      )
        throw new Unsupported();
      const key = property.key.name;
      return {
        name: this.name(property.value),
        init: (c) => this.wrap(`${from(c)}.${key}`, undefined, c),
      };
    });
  }

  private declared(d: VariableDeclarator): string[] {
    return this.lowered(d, false).map((plain) => plain.name);
  }

  private plainDeclarators(node: VariableDeclaration): PlainDeclarator[] {
    const rebuilt = node.declarations.some((d) => d.id.type !== 'Identifier');
    return node.declarations.flatMap((d) => this.lowered(d, rebuilt));
  }

  private source(node: Node): string {
    return this.code.slice(node.start, node.end);
  }

  private name(node: Pattern | Expression): string {
    if (node.type !== 'Identifier' || GENERATED_NAME.test(node.name))
      throw new Unsupported();
    return node.name;
  }

  // The text of a node with some of its children replaced
  private splice(node: Node, parts: [Node, string][]): string {
    let out = '';
    let at = node.start;
    for (const [child, text] of parts) {
      out += this.code.slice(at, child.start) + text;
      at = child.end;
    }
    return out + this.code.slice(at, node.end);
  }

  private wrap(text: string, original: string | undefined, c: Context): string {
    const { ex, isp } = c.helpers;
    const shown = marked(
      original === undefined ? '<unknown>' : limitLength(original)
    );
    return `(${shown}, ${ex} = ${text}, ${isp}(${ex}) ? await ${ex} : ${ex})`;
  }

  private newHelpers(): Helpers {
    return {
      ex: this.uid('ex'),
      msp: this.uid('msp'),
      isp: this.uid('isp'),
      aaitsi: this.uid('aaitsi'),
      sp: this.uid('sp'),
      sai: this.uid('sai'),
      de: this.uid('de'),
    };
  }

  private helperCode(h: Helpers): string {
    return (
      `const ${h.sp} = Symbol.for("@@mongosh.syntheticPromise");` +
      `const ${h.sai} = Symbol.for("@@mongosh.syntheticAsyncIterable");` +
      `let ${h.ex};` +
      `function ${h.msp}(p) { return Object.defineProperty(p, ${h.sp}, { value: true }); }` +
      `function ${h.aaitsi}(original) {` +
      `if (!original || !original[${h.sai}]) { return { iterable: original, isSyntheticAsyncIterable: false }; }` +
      `const originalIterator = original[Symbol.asyncIterator]();` +
      `let next; let returned;` +
      `return { isSyntheticAsyncIterable: true, iterable: {` +
      `[Symbol.iterator]() { return this; },` +
      `next() { let _next = next; next = undefined; return _next; },` +
      `return(value) { returned = { value }; return { value, done: true }; },` +
      `async expectNext() { next ??= await originalIterator.next(); },` +
      `async syncReturn() { if (returned) { await originalIterator.return(returned.value); } }` +
      `} }; }` +
      `function ${h.isp}(p) { return p && p[${h.sp}]; }` +
      `function ${h.de}(err) {` +
      `if (Object.prototype.toString.call(err) === '[object Error]' && err.message.includes('\\ufeff')) {` +
      `err.message = err.message.replace(/\\(\\s*"\\ufeff(.+?)\\ufeff"\\s*,(?:[^\\(]|\\([^)]*\\))*\\)/g, (m, o) => o); }` +
      `return err; }`
    );
  }

  // The body Babel gives a function that is not declared async: it runs the
  // original statements in an async function and returns the plain value when
  // that finished without waiting
  private wrapperBody(
    marker: string,
    helpers: Helpers,
    declare: boolean,
    build: (c: Omit<Context, 'scope' | 'top'>) => string
  ): string {
    const state = { fs: this.uid('fs'), srv: this.uid('srv') };
    const arv = this.uid('arv');
    const { fs, srv } = state;
    const body = build({
      mode: 'inner',
      helpers,
      state,
      insideWrappedForOf: false,
    });
    return (
      `{ ${JSON.stringify(`<async_rewriter>${marker}</>`)};` +
      (declare ? this.helperCode(helpers) : '') +
      `let ${fs} = "sync", ${srv};` +
      `const ${arv} = (async () => { try { { ${body} } } catch (err) { err = ${helpers.de}(err);` +
      ` { if (${fs} === "sync") { ${srv} = err; ${fs} = "threw"; } else throw err; } }` +
      ` finally { if (${fs} !== "threw") ${fs} = "returned"; } })();` +
      `if (${fs} === "returned") return ${srv}; else if (${fs} === "threw") throw ${srv};` +
      `${fs} = "async"; return ${helpers.msp}(${arv}); }`
    );
  }

  program(ast: Program): string {
    const statements: Statement[] = [];
    for (const node of ast.body) {
      if (
        node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportDefaultDeclaration' ||
        node.type === 'ExportAllDeclaration'
      )
        throw new Unsupported();
      statements.push(node);
    }
    const only = statements[0];
    const loneDirective =
      statements.length === 1 &&
      only.type === 'ExpressionStatement' &&
      only.directive !== undefined;
    const functionScope: Scope = {
      names: new Set(),
      parent: this.programScope,
    };
    for (const node of statements) {
      if (node.type === 'VariableDeclaration')
        for (const d of node.declarations)
          for (const name of this.declared(d))
            this.programScope.names.add(name);
      this.collectTopLevel(node, functionScope);
    }
    const helpers = this.newHelpers();
    const iife = this.wrapperBody(
      encodeURIComponent(UNKNOWN_FUNCTION),
      helpers,
      true,
      (partial) => {
        const c: Context = { ...partial, top: true, scope: functionScope };
        const cr = this.uid('cr');
        const moved = loneDirective
          ? `${cr} = ${this.source(only.type === 'ExpressionStatement' ? only.expression : only)};`
          : this.statements(statements, c, cr, true);
        return `var ${cr}; ${moved} return (${c.state.srv} = ${cr}, ${c.state.fs} === 'async' ? ${c.state.srv} : null);`;
      }
    );
    return (
      this.variables.map((v) => `var ${v};`).join('') +
      this.functions.join('') +
      `(() => ${iife})();`
    );
  }

  // Names that are visible in all of the typed code: `var` and functions outside
  // functions end up at the top of the program, `var` in a loop head stays local
  private collectTopLevel(node: Statement, local: Scope): void {
    this.eachVar(
      node,
      (name) => this.programScope.names.add(name),
      (name) => local.names.add(name),
      (name) => this.programScope.names.add(name)
    );
  }

  private eachVar(
    node: Statement,
    onVar: (name: string) => void,
    onHeadVar: (name: string) => void,
    onFunction?: (name: string) => void
  ): void {
    const head = (left: VariableDeclaration | Pattern | Expression) => {
      if (left.type === 'VariableDeclaration' && left.kind === 'var')
        for (const d of left.declarations) onHeadVar(this.name(d.id));
    };
    const all = (nodes: readonly Statement[]) => {
      for (const child of nodes)
        this.eachVar(child, onVar, onHeadVar, onFunction);
    };
    switch (node.type) {
      case 'VariableDeclaration':
        if (node.kind === 'var')
          for (const d of node.declarations) this.declared(d).forEach(onVar);
        break;
      case 'FunctionDeclaration':
        onFunction?.(this.name(node.id));
        break;
      case 'BlockStatement':
        all(node.body);
        break;
      case 'IfStatement':
        all(
          node.alternate ? [node.consequent, node.alternate] : [node.consequent]
        );
        break;
      case 'ForStatement':
        if (node.init) head(node.init);
        all([node.body]);
        break;
      case 'ForInStatement':
      case 'ForOfStatement':
        head(node.left);
        all([node.body]);
        break;
      case 'WhileStatement':
      case 'DoWhileStatement':
        all([node.body]);
        break;
      case 'TryStatement':
        all(node.block.body);
        if (node.handler) all(node.handler.body.body);
        if (node.finalizer) all(node.finalizer.body);
        break;
      case 'SwitchStatement':
        for (const sc of node.cases) all(sc.consequent);
        break;
      default:
    }
  }

  // let, const and (inside functions) function declarations of one statement list
  private lexicalNames(
    list: readonly Statement[],
    c: Context,
    into: Set<string>
  ) {
    for (const node of list) {
      if (node.type === 'VariableDeclaration' && node.kind !== 'var')
        for (const d of node.declarations)
          for (const name of this.declared(d)) into.add(name);
      else if (node.type === 'FunctionDeclaration' && !c.top)
        into.add(this.name(node.id));
    }
  }

  private statements(
    list: readonly Statement[],
    c: Context,
    cr: string,
    atProgram = false
  ): string {
    return list.map((s) => this.statement(s, c, cr, true, atProgram)).join(' ');
  }

  private block(node: BlockStatement, c: Context, cr: string, extra?: string) {
    const scope: Scope = { names: new Set(), parent: c.scope };
    if (extra !== undefined) scope.names.add(extra);
    this.lexicalNames(node.body, c, scope.names);
    return `{ ${this.statements(node.body, { ...c, scope }, cr)} }`;
  }

  private declarators(node: VariableDeclaration, c: Context): string {
    if (node.kind !== 'var' && node.kind !== 'let' && node.kind !== 'const')
      throw new Unsupported();
    return (
      `${node.kind} ` +
      this.plainDeclarators(node)
        .map((plain) => plain.name + (plain.init ? ` = ${plain.init(c)}` : ''))
        .join(', ')
    );
  }

  // For places where the parentheses of the typed code are not copied
  private grouped(node: Expression, c: Context, top = true): string {
    const text = this.expression(node, c, top);
    return node.type === 'SequenceExpression' ? `(${text})` : text;
  }

  private statement(
    node: Statement,
    c: Context,
    cr: string,
    inList: boolean,
    atProgram = false
  ): string {
    const sub = (child: Statement, context = c) =>
      this.statement(child, context, cr, false);
    switch (node.type) {
      case 'ExpressionStatement': {
        if (node.directive !== undefined) throw new Unsupported();
        const text = this.grouped(node.expression, c);
        return c.top ? `${cr} = ${text};` : `(${text});`;
      }
      case 'VariableDeclaration': {
        // Babel flattens patterns differently when there is no statement list.
        if (
          !inList &&
          node.declarations.some(({ id }) => id.type !== 'Identifier')
        )
          throw new Unsupported();
        if (!c.top || (node.kind !== 'var' && !atProgram))
          return `${this.declarators(node, c)};`;
        if (!inList) throw new Unsupported();
        let out = '';
        for (const plain of this.plainDeclarators(node)) {
          this.variables.push(plain.name);
          if (plain.init)
            out += `const ${this.uid('v')} = ${plain.name} = ${plain.init(c)};`;
        }
        return out;
      }
      case 'FunctionDeclaration': {
        if (!inList) throw new Unsupported();
        if (!c.top) return this.function(node, c);
        this.functions.push(this.function(node, undefined));
        return `${cr} = ${this.name(node.id)};`;
      }
      case 'ReturnStatement': {
        if (!node.argument) return 'return;';
        if (c.mode === 'async')
          return `return ${this.grouped(node.argument, c)};`;
        const { fs, srv } = c.state;
        return `return (${srv} = ${this.grouped(node.argument, c, false)}, ${fs} === 'async' ? ${srv} : null);`;
      }
      case 'IfStatement': {
        const consequent = sub(node.consequent);
        if (!node.alternate)
          return `if (${this.expression(node.test, c)}) ${consequent}`;
        // Babel prints braces here, which makes it a block in its output
        const braced = this.endsWithIf(node.consequent, c)
          ? `{ ${consequent} }`
          : consequent;
        return `if (${this.expression(node.test, c)}) ${braced} else ${sub(node.alternate)}`;
      }
      case 'BlockStatement':
        return this.block(node, c, cr);
      case 'EmptyStatement':
        return ';';
      case 'ThrowStatement':
        return `throw ${this.grouped(node.argument, c)};`;
      case 'BreakStatement':
      case 'ContinueStatement':
        if (node.label) throw new Unsupported();
        return node.type === 'BreakStatement' ? 'break;' : 'continue;';
      case 'WhileStatement':
        return `while (${this.expression(node.test, c)}) ${sub(node.body)}`;
      case 'DoWhileStatement':
        return `do ${sub(node.body)} while (${this.expression(node.test, c)});`;
      case 'ForStatement': {
        const scope: Scope = { names: new Set(), parent: c.scope };
        const inner = { ...c, scope };
        let init = '';
        if (node.init?.type === 'VariableDeclaration') {
          for (const d of node.init.declarations) {
            const name = this.name(d.id);
            if (node.init.kind !== 'var') scope.names.add(name);
          }
          init = this.declarators(node.init, inner);
        } else if (node.init) init = this.expression(node.init, inner);
        // Not allowed here without the parentheses, which are gone by now
        if (/\bin\b/.test(init)) throw new Unsupported();
        const test = node.test ? this.expression(node.test, inner) : '';
        const update = node.update ? this.expression(node.update, inner) : '';
        return `for (${init}; ${test}; ${update}) ${sub(node.body, inner)}`;
      }
      case 'ForInStatement': {
        const { left, inner } = this.loopHead(node, c);
        return `for (${left} in ${this.expression(node.right, inner)}) ${sub(node.body, inner)}`;
      }
      case 'ForOfStatement':
        return this.forOf(node, c, cr);
      case 'TryStatement':
        return this.try(node, c, cr, inList);
      case 'SwitchStatement': {
        const scope: Scope = { names: new Set(), parent: c.scope };
        const inner = { ...c, scope };
        // Babel resolves the discriminant outside the cases, but a function
        // written in it against the names the cases declare
        const discriminant: Scope = {
          names: new Set(),
          parent: c.scope,
          functions: scope,
        };
        for (const sc of node.cases)
          this.lexicalNames(sc.consequent, c, scope.names);
        return (
          `switch (${this.expression(node.discriminant, { ...c, scope: discriminant })}) {` +
          node.cases
            .map(
              (sc) =>
                (sc.test
                  ? `case ${this.expression(sc.test, inner)}:`
                  : 'default:') + this.statements(sc.consequent, inner, cr)
            )
            .join(' ') +
          '}'
        );
      }
      default:
        throw new Unsupported();
    }
  }

  private endsWithIf(node: Statement, c: Context): boolean {
    switch (node.type) {
      case 'IfStatement':
        return true;
      case 'ForStatement':
      case 'ForInStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
        return this.endsWithIf(node.body, c);
      case 'ForOfStatement':
        // Outside a rewritten loop it becomes a block
        return c.insideWrappedForOf && this.endsWithIf(node.body, c);
      default:
        return false;
    }
  }

  private loopHead(node: ForInStatement | ForOfStatement, c: Context) {
    const scope: Scope = { names: new Set(), parent: c.scope };
    const inner = { ...c, scope };
    if (node.left.type !== 'VariableDeclaration')
      return {
        left: this.target(node.left, inner),
        inner,
        declared: undefined,
      };
    const [d] = node.left.declarations;
    if (node.left.declarations.length !== 1 || d.init) throw new Unsupported();
    const name = this.name(d.id);
    if (node.left.kind !== 'var') scope.names.add(name);
    return {
      left: this.declarators(node.left, inner),
      inner,
      declared: { kind: node.left.kind, name },
    };
  }

  // The left side of an assignment or loop: never awaited itself
  private target(node: Pattern | Expression, c: Context): string {
    if (node.type === 'Identifier') return this.name(node);
    if (node.type === 'MemberExpression')
      return this.expression(node, c, false);
    throw new Unsupported();
  }

  private forOf(node: ForOfStatement, c: Context, cr: string): string {
    if (node.await) throw new Unsupported();
    if (c.insideWrappedForOf) {
      const { left, inner } = this.loopHead(node, c);
      return `for (${left} of ${this.grouped(node.right, inner)}) ${this.statement(node.body, inner, cr, false)}`;
    }
    const item = this.uid('i');
    const info = this.uid('ii');
    const isAsync = this.uid('isai');
    const iterable = this.uid('it');
    const { left, declared } = this.loopHead(node, c);
    const right = this.grouped(node.right, c);
    const bodyScope: Scope = { names: new Set(), parent: c.scope };
    if (declared && declared.kind !== 'var') bodyScope.names.add(declared.name);
    const body = this.statement(
      node.body,
      { ...c, scope: bodyScope, insideWrappedForOf: true },
      cr,
      false
    );
    const unknown = (text: string) => this.wrap(text, undefined, c);
    return (
      `{ const ${info} = ${unknown(`${c.helpers.aaitsi}(${right})`)};` +
      `const ${isAsync} = ${unknown(`${info}.isSyntheticAsyncIterable`)};` +
      `const ${iterable} = ${unknown(`${info}.iterable`)};` +
      `try { ${isAsync} && (await ${iterable}.expectNext());` +
      `for (const ${item} of (${marked(limitLength(this.source(node.right)))}, ${iterable})) {` +
      (declared
        ? `${declared.kind} ${declared.name} = ${item};`
        : `${left} = ${item};`) +
      `try { ${body} } finally { ${isAsync} && (await ${iterable}.expectNext()); } }` +
      `} finally { ${isAsync} && (await ${iterable}.syncReturn()); } }`
    );
  }

  private try(node: TryStatement, c: Context, cr: string, inList: boolean) {
    const fallback = this.uid('err');
    const handler: CatchClause | null | undefined = node.handler;
    const param = handler?.param ? this.name(handler.param) : fallback;
    const { de } = c.helpers;
    const catchable = (name: string) =>
      `!${name} || !${this.wrap(`${name}[${this.wrap(UNCATCHABLE, undefined, c)}]`, undefined, c)}`;
    const block = this.block(node.block, c, cr);
    const handlerBody = handler
      ? this.block(handler.body, c, cr, handler.param ? param : undefined)
      : `{ throw ${param}; }`;
    if (!node.finalizer)
      return (
        `try ${block} catch (${param}) { ${param} = ${de}(${param});` +
        ` { if (${catchable(param)}) ${handlerBody} else throw ${param}; } }`
      );
    if (!inList) throw new Unsupported();
    const isCatchable = this.uid('isCatchable');
    const innerExc = this.uid('innerExc');
    return (
      `let ${isCatchable} = true;` +
      `try ${block} catch (${param}) { ${param} = ${de}(${param});` +
      ` { ${isCatchable} = ${catchable(param)};` +
      ` if (${isCatchable}) try ${handlerBody} catch (${innerExc}) { ${innerExc} = ${de}(${innerExc});` +
      ` { ${isCatchable} = ${catchable(innerExc)}; throw ${innerExc}; } } else throw ${param}; } }` +
      ` finally { if (${isCatchable}) ${this.block(node.finalizer, c, cr)} }`
    );
  }

  // `outer` is undefined for a declaration that moves to the top of the program
  private function(node: AnyFunction, outer: Context | undefined): string {
    const { prefix, params, body, asFunction } = this.functionParts(
      node,
      outer,
      this.source(node)
    );
    if (node.type === 'ArrowFunctionExpression')
      return asFunction
        ? `${prefix}function (${params}) ${body}`
        : `${prefix}(${params}) => ${body}`;
    const id = node.id ? ` ${this.name(node.id)}` : '';
    return `${prefix}function${id}(${params}) ${body}`;
  }

  // `original` is what toString() of the function gives in the shell
  private functionParts(
    node: AnyFunction,
    outer: Context | undefined,
    original: string,
    accessor = false
  ): { prefix: string; params: string; body: string; asFunction: boolean } {
    if (node.generator) throw new Unsupported();
    // Babel reads parameters from the first default value on out of
    // `arguments`, and for that turns an arrow function into a function
    const firstDefault = node.params.findIndex(
      (p) => p.type === 'AssignmentPattern'
    );
    const hasDefaults = firstDefault >= 0;
    const simple = node.params.every((p) => p.type === 'Identifier');
    if (!simple) {
      // Babel puts the body into one more function when it sees `eval`
      for (const p of node.params)
        if (p.type !== 'Identifier' && this.source(p).includes('eval'))
          throw new Unsupported();
    }
    if (
      hasDefaults &&
      (accessor ||
        (node.type === 'ArrowFunctionExpression' && usesOwnContext(node)))
    )
      throw new Unsupported();
    const fromArguments: { name: string; index: number; value?: Expression }[] =
      [];
    // Babel moves an object pattern into the body: `({ a }) => a` becomes
    // `(_ref) => { let a = _ref.a; return a; }`
    const moved: PlainDeclarator[][] = [];
    const params = node.params.map((p, index) => {
      if (hasDefaults && index >= firstDefault) {
        const isDefault = p.type === 'AssignmentPattern';
        const name = this.name(isDefault ? p.left : p);
        fromArguments.push({
          name,
          index,
          value: isDefault ? p.right : undefined,
        });
        return name;
      }
      if (p.type !== 'ObjectPattern') return this.name(p);
      const temporary = this.temporaries.names.get(p);
      if (temporary === undefined || hasDefaults) throw new Unsupported();
      moved.push(this.patternParts(p, () => temporary));
      return temporary;
    });
    const scope: Scope = {
      names: new Set(params),
      parent: outer
        ? (outer.scope.functions ?? outer.scope)
        : this.programScope,
    };
    const movedNames = moved.flat().map((plain) => plain.name);
    // Babel changes the body when it declares one of these names again
    const guarded = simple
      ? new Set<string>()
      : new Set([...params, ...movedNames]);
    // The same when the body declares a name that a default value reads
    for (const { value } of fromArguments) namesIn(value, guarded);
    const declare = (name: string) => {
      if (guarded.has(name)) throw new Unsupported();
      scope.names.add(name);
    };
    const prelude = (c: Context) => {
      const unknown = (text: string) => this.wrap(text, undefined, c);
      return (
        fromArguments
          .map(({ name, index, value }) =>
            value
              ? `let ${name} = ${unknown('arguments.length')} > ${index} && ${unknown(`arguments[${index}]`)} !== undefined ? ${unknown(`arguments[${index}]`)} : ${this.grouped(value, c)};`
              : `let ${name} = ${unknown('arguments.length')} > ${index} ? ${unknown(`arguments[${index}]`)} : undefined;`
          )
          .join('') +
        moved
          .map(
            (parts) =>
              `let ${parts.map((plain) => `${plain.name} = ${plain.init?.(c) ?? ''}`).join(', ')};`
          )
          .join('')
      );
    };
    if (node.type === 'FunctionExpression' && node.id)
      scope.names.add(this.name(node.id));
    const body = node.body;
    if (body.type === 'BlockStatement') {
      for (const s of body.body) {
        if (s.type === 'ExpressionStatement' && s.directive !== undefined)
          throw new Unsupported();
        if (s.type === 'FunctionDeclaration' && guarded.has(this.name(s.id)))
          throw new Unsupported();
        this.eachVar(s, declare, declare);
      }
    }
    const helpers = outer ? outer.helpers : this.newHelpers();
    const marker = encodeURIComponent(original);
    const build = (partial: Omit<Context, 'scope' | 'top'>): string => {
      const c: Context = { ...partial, top: false, scope };
      for (const name of movedNames) {
        // Babel wraps the body in another function when a name is declared twice
        if (scope.names.has(name)) throw new Unsupported();
      }
      if (body.type === 'BlockStatement') {
        const lexical = new Set<string>();
        this.lexicalNames(body.body, c, lexical);
        for (const name of lexical) declare(name);
      }
      for (const name of movedNames) {
        if (scope.names.has(name)) throw new Unsupported();
        scope.names.add(name);
      }
      if (body.type !== 'BlockStatement')
        return prelude(c) + this.statementForArrowValue(body, c);
      return prelude(c) + this.statements(body.body, c, '');
    };
    let text: string;
    if (node.async) {
      const state = { fs: '', srv: '' };
      text =
        `{ ${JSON.stringify(`<async_rewriter>${marker}</>`)};` +
        (outer ? '' : this.helperCode(helpers)) +
        `try { ${build({ mode: 'async', helpers, state, insideWrappedForOf: false })} }` +
        ` catch (err) { err = ${helpers.de}(err); { throw err; } } }`;
    } else {
      text = this.wrapperBody(marker, helpers, !outer, build);
    }
    return {
      prefix: node.async ? 'async ' : '',
      params: (hasDefaults ? params.slice(0, firstDefault) : params).join(', '),
      body: text,
      asFunction: hasDefaults,
    };
  }

  private statementForArrowValue(body: Expression, c: Context): string {
    if (c.mode === 'async') return `return ${this.grouped(body, c)};`;
    const { fs, srv } = c.state;
    return `return (${srv} = ${this.grouped(body, c, false)}, ${fs} === 'async' ? ${srv} : null);`;
  }

  private argument(
    node: Expression | SpreadElement,
    c: Context
  ): [Node, string] {
    if (node.type === 'SpreadElement') {
      // V8 can expose Babel's exact temporary names in a non-iterable error.
      if (node.argument.type === 'SequenceExpression') throw new Unsupported();
      return [node, `...${this.grouped(node.argument, c)}`];
    }
    return [node, this.expression(node, c)];
  }

  // `awaitable` is false where Babel leaves the outermost node alone
  private expression(node: Expression, c: Context, awaitable = true): string {
    let wrapped = false;
    const text = this.expressionText(node, c, (inner) => {
      if (!awaitable) return inner;
      wrapped = true;
      return this.wrap(inner, c.synthetic ? undefined : this.source(node), c);
    });
    this.lastWasWrapped = wrapped;
    return text;
  }

  private expressionText(
    node: Expression,
    c: Context,
    maybe: (text: string) => string
  ): string {
    const one = (child: Expression): [Node, string] => [
      child,
      this.expression(child, c),
    ];
    switch (node.type) {
      case 'Identifier': {
        const name = this.name(node);
        return isBound(name, c.scope) ? name : maybe(name);
      }
      case 'Literal':
      case 'ThisExpression':
        return this.source(node);
      case 'TemplateLiteral':
        return this.splice(node, node.expressions.map(one));
      case 'TaggedTemplateExpression':
        return maybe(this.splice(node, [one(node.tag), one(node.quasi)]));
      case 'ArrayExpression': {
        const parts: [Node, string][] = [];
        for (const element of node.elements)
          if (element) parts.push(this.argument(element, c));
        return this.splice(node, parts);
      }
      case 'ObjectExpression': {
        const parts: [Node, string][] = [];
        for (const property of node.properties) {
          if (property.type === 'SpreadElement') {
            parts.push(this.argument(property, c));
            continue;
          }
          const { key } = property;
          // Babel turns a shorthand `__proto__` into a computed key, so that it
          // stays an ordinary property
          const isProto =
            !property.computed &&
            ((key.type === 'Identifier' && key.name === '__proto__') ||
              (key.type === 'Literal' && key.value === '__proto__'));
          const keyText = (shorthand: boolean) =>
            property.computed
              ? `[${this.grouped(key, c)}]`
              : shorthand && isProto
                ? '["__proto__"]'
                : this.source(key);
          if (property.kind !== 'init' || property.method) {
            if (property.value.type !== 'FunctionExpression')
              throw new Unsupported();
            const accessor = property.kind !== 'init';
            // Babel does not rewrite the computed key of a getter or setter
            if (
              accessor &&
              property.computed &&
              key.type !== 'Identifier' &&
              key.type !== 'Literal'
            )
              throw new Unsupported();
            const fn = this.functionParts(
              property.value,
              c,
              accessor ? this.source(property) : UNKNOWN_FUNCTION,
              accessor
            );
            parts.push([
              property,
              accessor
                ? `${property.kind} ${property.computed ? `[${this.source(key)}]` : this.source(key)}(${fn.params}) ${fn.body}`
                : `${keyText(true)}: ${fn.prefix}function (${fn.params}) ${fn.body}`,
            ]);
            continue;
          }
          const value = this.expression(property.value, c);
          if (property.shorthand) {
            parts.push([property, `${keyText(true)}: ${value}`]);
            continue;
          }
          if (property.computed) parts.push(one(property.key));
          parts.push([property.value, value]);
        }
        return this.splice(node, parts);
      }
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return this.function(node, c);
      case 'UnaryExpression': {
        const { argument } = node;
        if (node.operator === 'typeof' && argument.type === 'Identifier') {
          const name = this.name(argument);
          return `(typeof ${name} === "undefined" ? "undefined" : typeof ${this.expression(argument, c)})`;
        }
        return this.splice(node, [
          [argument, this.expression(argument, c, node.operator !== 'delete')],
        ]);
      }
      case 'UpdateExpression':
        return maybe(
          this.splice(node, [
            [node.argument, this.expression(node.argument, c, false)],
          ])
        );
      case 'BinaryExpression':
        if (node.left.type === 'PrivateIdentifier') throw new Unsupported();
        return this.splice(node, [one(node.left), one(node.right)]);
      case 'LogicalExpression':
        return this.splice(node, [one(node.left), one(node.right)]);
      case 'ConditionalExpression':
        return this.splice(node, [
          one(node.test),
          one(node.consequent),
          one(node.alternate),
        ]);
      case 'SequenceExpression':
        // Babel prints a comma expression inside another one without parentheses
        return node.expressions
          .map((part) => {
            const text = this.expression(part, c);
            return this.lastWasWrapped ? text.slice(1, -1) : text;
          })
          .join(', ');
      case 'AssignmentExpression':
        return this.splice(node, [
          [node.left, this.target(node.left, c)],
          one(node.right),
        ]);
      case 'CallExpression': {
        const { callee } = node;
        if (callee.type === 'Super') throw new Unsupported();
        // In a chain with `?.` Babel awaits the callee like any other value
        const plain =
          !inOptionalPart(node) &&
          (callee.type === 'MemberExpression' ||
            (callee.type === 'Identifier' && callee.name === 'eval'));
        return maybe(
          this.splice(node, [
            [callee, this.expression(callee, c, !plain)],
            ...node.arguments.map((a) => this.argument(a, c)),
          ])
        );
      }
      case 'NewExpression':
        return maybe(
          this.splice(node, [
            one(node.callee),
            ...node.arguments.map((a) => this.argument(a, c)),
          ])
        );
      case 'MemberExpression': {
        const { object, property } = node;
        if (object.type === 'Super' || property.type === 'PrivateIdentifier')
          throw new Unsupported();
        const parts = [one(object)];
        if (node.computed) parts.push(one(property));
        return maybe(this.splice(node, parts));
      }
      case 'ChainExpression':
        return this.expressionText(node.expression, c, maybe);
      case 'AwaitExpression':
        return this.splice(node, [
          [node.argument, this.expression(node.argument, c, false)],
        ]);
      default:
        throw new Unsupported();
    }
  }
}

export function fastAsyncRewrite(code: string): string | undefined {
  try {
    const ast = parse(code, { ecmaVersion: 2025, sourceType: 'script' });
    const temporaries = planTemporaries(ast);
    return temporaries && new Rewriter(code, temporaries).program(ast);
  } catch {
    // Syntax errors too: the message people see is Babel's
    return undefined;
  }
}
