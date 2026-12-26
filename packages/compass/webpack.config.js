'use strict';
// @ts-check
const fs = require('node:fs');
const path = require('node:path');
// @ts-ignore
const { Target: HadronBuildTarget } = require('@mongodb-js/hadron-build');
const MinimizerPlugin = require('minimizer-webpack-plugin');
const { WebpackDependenciesPlugin } = require('@mongodb-js/sbom-tools');

const {
  createElectronMainConfig,
  createElectronRendererConfig,
  sharedExternals,
  webpackArgsWithDefaults,
  isServe,
  webpack,
  merge,
} = require('@mongodb-js/webpack-config-compass');

// The package does not export this file
function mongoshVersion() {
  const { MONGOSH_VERSION } = require(
    path.join(
      path.dirname(require.resolve('@mongosh/shell-api')),
      'mongosh-version.js'
    )
  );
  return `v${MONGOSH_VERSION}`;
}

/**
 * @type {(env: Record<string, any>, args: Record<string, any>) => import('webpack').Configuration}
 */
module.exports = (_env, args) => {
  const opts = {
    ...webpackArgsWithDefaults(args),
    outputPath: path.resolve(__dirname, 'build'),
    hot: true,
  };

  process.env.NODE_ENV = opts.nodeEnv;

  const mainConfig = createElectronMainConfig({
    ...opts,
    // Explicitly provide entry name and outputFilename so that it's not changed
    // between dev, prod, or any other build mode. It's important for the main
    // entrypoint as it would be require additional logic for electron to start
    // the app correctly. Having a stable name allows us to avoid this
    entry: { main: path.resolve(__dirname, 'src', 'main', 'index.ts') },
    outputFilename: '[name].js',
  });

  // `WebpackPluginStartElectron` is a singleton keyed on the webpack target.
  // Utility and preload configs also target Electron, so keeping the plugin on
  // them would let them take over from the real main config and race which
  // one launches the app. Only the main config launches it.
  const withoutStartElectron = (config) => ({
    ...config,
    plugins: (config.plugins ?? []).filter(
      (plugin) => plugin.constructor.name !== 'WebpackPluginStartElectron'
    ),
  });

  // The shared config replaces `URL` everywhere with the whatwg-url package
  // because of browser bugs fixed in 2024. This Electron has the fixes, so the
  // built-in one saves loading 300 KB in every process
  const nativeUrl = (config) =>
    merge(
      {
        ...config,
        plugins: (config.plugins ?? []).filter(
          (plugin) => plugin.constructor.name !== 'ProvidePlugin'
        ),
      },
      {
        resolve: {
          alias: {
            'whatwg-url$': path.join(__dirname, 'startup/native-url.js'),
          },
        },
      }
    );

  // Every directory in @mongodb-js/compass-utilities is a utility process: its
  // entry is `<name>/index.mts` and it is built to `<name>.mjs`, which main
  // forks. Adding a utility means adding a directory there, nothing here.
  const utilitiesDir = path.join(
    path.dirname(require.resolve('@mongodb-js/compass-utilities/package.json')),
    'src'
  );
  const utilityEntries = Object.fromEntries(
    fs
      .readdirSync(utilitiesDir, { withFileTypes: true })
      // The assistant is left out of this build, nothing would start its utility
      .filter((entry) => entry.isDirectory() && entry.name !== 'ai-assistant')
      .map(({ name }) => [name, path.join(utilitiesDir, name, 'index.mts')])
  );

  const utilitiesConfig = withoutStartElectron(
    createElectronMainConfig({
      ...opts,
      // Utilities are never coverage instrumented: istanbul's preamble calls
      // `new Function('return this')`, and utility processes are forked with
      // NODE_OPTIONS forbidding code generation from strings (application.ts),
      // so an instrumented utility crashes on load.
      coverage: '',
      entry: utilityEntries,
      outputFilename: '[name].mjs',
    })
  );

  const preloadConfig = withoutStartElectron(
    createElectronMainConfig({
      ...opts,
      entry: { preload: path.resolve(__dirname, 'src', 'preload', 'index.ts') },
      outputFilename: '[name].js',
    })
  );

  const replaceTextLoader = path.resolve(
    __dirname,
    'startup/replace-text-loader.js'
  );
  const lodashRule = {
    test: /[\\/]packages[\\/][^\\/]+[\\/]src[\\/].*\.[mc]?[jt]sx?$/,
    exclude: /node_modules/,
    enforce: /** @type {const} */ ('pre'),
    loader: path.resolve(__dirname, 'startup/lodash-loader.js'),
  };
  // The driver runs in the data-service utility, and the shell has its own copy
  const driverRules = [
    {
      // The driver looks for expired connections 10 times per second and
      // server, which was nearly all of the CPU use while idle. New
      // connections are opened on demand and don't wait for this timer
      test: /[\\/]mongodb[\\/]lib[\\/]cmap[\\/]connection_pool\.js$/,
      loader: replaceTextLoader,
      options: {
        from: 'minPoolSizeCheckFrequencyMS ?? 100,',
        to: 'minPoolSizeCheckFrequencyMS ?? 10000,',
      },
    },
    {
      // Every connection kept its own 0.7 MB copy of all certificates
      test: /[\\/]devtools-proxy-support[\\/]dist[\\/]system-ca\.js$/,
      loader: replaceTextLoader,
      options: {
        from: "return [...ca].join('\\n');",
        to: "const merged = [...ca].join('\\n'); return (mergeCA.last = merged === mergeCA.last ? mergeCA.last : merged);",
      },
    },
    {
      // With command monitoring on, the driver decoded every cursor reply
      // twice: once for an event whose listener only logs the duration
      test: /[\\/]mongodb[\\/]lib[\\/]cmap[\\/]connection\.js$/,
      loader: replaceTextLoader,
      options: {
        replacements: [
          [
            'message.moreToCome ? { ok: 1 } : (object ??= document.toObject(bsonOptions)), started',
            'message.moreToCome || responseType != null ? { ok: 1 } : (object ??= document.toObject(bsonOptions)), started',
          ],
        ],
      },
    },
    {
      // Listed all fields of every document of a reply, but a document is
      // only decoded as a whole. Now the list is made when it is asked for
      test: /[\\/]mongodb[\\/]lib[\\/]cmap[\\/]wire_protocol[\\/]on_demand[\\/]document\.js$/,
      loader: replaceTextLoader,
      options: {
        replacements: [
          [
            `        this.elements = elements ?? (0, bson_1.parseToElementsToArray)(this.bson, offset);
    }`,
            `        this.knownElements = elements;
    }
    get elements() {
        return (this.knownElements ??= (0, bson_1.parseToElementsToArray)(this.bson, this.offset));
    }`,
          ],
        ],
      },
    },
  ];
  const disabledAI = path.resolve(__dirname, 'src/app/disabled-ai.ts');
  const rendererConfig = createElectronRendererConfig({
    ...opts,
    entry: path.resolve(__dirname, 'src', 'app', 'index.ts'),
  });

  // Having persistent build cache makes initial dev build slower, but
  // subsequent builds much much faster
  const cache = {
    /** @type {'filesystem'} */
    type: 'filesystem',
    allowCollectingMemory: opts.nodeEnv !== 'production',
    buildDependencies: {
      config: [__filename],
    },
  };

  const snapshot = {
    unmanagedPaths: [
      // Dependencies we would like to have able to be updated while
      // we are running Compass locally. This is useful for the `sync-to-compass`
      // scripts in these projects work.
      path.resolve('..', '..', 'node_modules', '@mongosh', 'browser-repl'),
      path.resolve('..', '..', 'node_modules', '@mongodb-js', 'diagramming'),
    ],
  };

  // Having runtime outside of entries means less rebuilding when dependencies
  // change (default is runtime is part of the entry and the whole entry needs
  // a rebuild when dependency tree changes)
  const optimization = {
    /** @type {'single'} */
    runtimeChunk: 'single',
    // One non-ASCII character makes V8 store a whole bundle as UTF-16, which
    // doubles the memory its source takes
    minimizer: [
      new MinimizerPlugin({ terserOptions: { format: { ascii_only: true } } }),
    ],
    splitChunks: {
      /** @type {'all'} */
      chunks: 'all',
      maxInitialRequests: Infinity,
      minSize: 0,
      // Ignore all other splitting rules and enforce the split if we are
      // hitting a 4mb limit for a single chunk (this gives us a reasonable
      // amount of chunks loaded by the renderer in parallel)
      maxSize: 4_000_000,
    },
  };

  const target = new HadronBuildTarget(__dirname);

  // This should be provided either with env vars directly or from hadron-build
  // when application is compiled
  const hadronEnvConfig = {
    // Required env variables with defaults
    HADRON_APP_VERSION: target.version,
    HADRON_DISTRIBUTION: target.distribution,
    HADRON_PRODUCT: target.name,
    HADRON_PRODUCT_NAME: isServe(opts)
      ? `${target.productName} Local`
      : target.productName,
    HADRON_READONLY: String(target.readonly),
    HADRON_ISOLATED: String(target.isolated),
    HADRON_CHANNEL: target.channel,
    // Optional env variables that will be set only by Evergreen CI for publicly
    // published releases
    HADRON_METRICS_INTERCOM_APP_ID: null,
    HADRON_METRICS_SEGMENT_API_KEY: null,
    HADRON_METRICS_SEGMENT_HOST: null,
  };

  const compileOnlyPlugins = isServe(opts)
    ? []
    : [
        // ignoring type here as JSDoc still uses webpack@4 that is
        // resolved from plugins not yet updated to the new config
        /** @type {any} */ (
          new WebpackDependenciesPlugin({
            outputFilename: path.resolve(
              __dirname,
              '..',
              '..',
              '.sbom',
              'dependencies.json'
            ),
            includeExternalProductionDependencies: true,
            includePackages: ['electron'],
          })
        ),
      ];

  const plugins = [
    new webpack.EnvironmentPlugin(hadronEnvConfig),
    new webpack.DefinePlugin({
      'process.env.COMPASS_DISABLE_TELEMETRY': '"1"',
    }),
    ...compileOnlyPlugins,
  ];

  return [
    merge(nativeUrl(mainConfig), {
      name: 'main',
      dependencies: ['utilities', 'preload'],
      cache,
      snapshot,
      optimization: { minimizer: optimization.minimizer },
      module: {
        rules: [
          {
            // The index files of our own packages also export React components.
            // Without this, main evaluates all of compass-components at startup.
            // Not for compass-user-data: it re-exports zod, and webpack then
            // turns z.coerce.date() into z.date()
            test: /[\\/]packages[\\/]compass-(?!user-data[\\/])[^\\/]+[\\/]src[\\/]/,
            sideEffects: false,
          },
          lodashRule,
        ],
      },
      plugins,
    }),
    merge(nativeUrl(utilitiesConfig), {
      name: 'utilities',
      cache,
      snapshot,
      // Emitted as ESM so the utility can use `import.meta`
      experiments: { outputModule: true },
      output: { module: true },
      // The eval devtool wraps modules in `eval`, where `import.meta` is a
      // syntax error
      devtool: 'source-map',
      // Leave `import.meta` and `createRequire` to the runtime: utilities
      // resolve files that must stay on disk, like the shell's worker script,
      // and webpack would otherwise bundle them
      module: {
        parser: { javascript: { importMeta: false, createRequire: false } },
        rules: [...driverRules, lodashRule],
      },
      // `require` does not exist in ESM output, so CommonJS externals have to
      // go through `createRequire`
      externals: Object.fromEntries(
        [
          ...sharedExternals,
          // Starts its worker thread on its own file, which has to be the
          // real one rather than this bundle
          'web-worker',
        ].map((name) => [name, `node-commonjs ${name}`])
      ),
      resolve: {
        alias: {
          // Same as the renderer: Atlas Local is a native dependency the app
          // does not ship for this flow, and bundling it only adds megabytes
          '@mongodb-js/atlas-local': false,
        },
      },
      // Utilities share the heavy Node-side dependencies (the driver, the MCP
      // server, their transitive graph) instead of every utility bundling its
      // own copy.
      optimization: {
        minimizer: optimization.minimizer,
        splitChunks: {
          chunks: 'all',
          cacheGroups: {
            // Only the sharing rule: everything else stays in the utility that
            // uses it, so this does not fragment the output
            default: false,
            defaultVendors: false,
            utilitiesVendor: {
              name: 'utilities-vendor',
              chunks: 'all',
              minChunks: 2,
              reuseExistingChunk: true,
            },
          },
        },
      },
      plugins,
    }),
    merge(preloadConfig, {
      name: 'preload',
      target: 'electron-preload',
      cache,
      snapshot,
      module: {
        rules: [
          {
            // It needs two small functions of this package. The index file also
            // exports the RPC client, and that brings BSON and core-js
            test: /[\\/]packages[\\/]compass-events[\\/]src[\\/]/,
            sideEffects: false,
          },
        ],
      },
      plugins,
    }),
    merge(nativeUrl(rendererConfig), {
      cache,
      snapshot,
      // Built by shell-worker/build.js
      externals: {
        '@wasm-fmt/oxc_fmt/node': 'commonjs ./formatter/index.js',
      },
      // Chunk splitting makes sense only for renderer processes where the
      // amount of dependencies is massive and can benefit from them more
      optimization,
      module: {
        rules: [
          ...(process.env.COMPASS_REACT_COMPILER === '1'
            ? [
                {
                  test: /\.[jt]sx?$/,
                  include: (file) =>
                    /^\.\.[\\/]([^\\/]+)[\\/]src[\\/]/.test(
                      path.relative(__dirname, file)
                    ) || /^src[\\/]/.test(path.relative(__dirname, file)),
                  exclude: /[\\/]node_modules[\\/]/,
                  enforce: 'pre',
                  loader: path.resolve(__dirname, 'react-compiler-loader.js'),
                },
              ]
            : []),
          ...driverRules,
          lodashRule,
          {
            // These components only need to initialize when something uses them.
            test: /[\\/]@leafygreen-ui[\\/](card|chip|code|combobox|copyable|info-sprinkle|pipeline|radio-box-group|radio-group|segmented-control|select|table|tabs|text-area)[\\/]dist[\\/]esm[\\/]index\.js$/,
            sideEffects: false,
          },
          {
            // Only the assistant uses them, with an animation player of 300 KB
            test: /[\\/]node_modules[\\/](@lg-chat[\\/][^\\/]+|react-lottie-player)[\\/]dist[\\/]/,
            sideEffects: false,
          },
          {
            // Otherwise everything an index file exports is loaded at startup,
            // also what only a tab that is loaded later uses
            // Not compass-user-data: its zod re-export breaks, as in main above
            test: /[\\/]packages[\\/](compass-(?!components[\\/]src[\\/]force-|crud[\\/]src[\\/]stores[\\/]disable-|user-data[\\/])[^\\/]+|databases-collections|hadron-document|connection-form|mock-data-generator)[\\/]src[\\/].*\.[jt]sx?$/,
            sideEffects: false,
          },
          {
            // Reading `document.fonts.ready` lays out the whole page, and every
            // JSON document did that. Once the fonts are loaded they stay so
            test: /[\\/]@codemirror[\\/]view[\\/]dist[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  `if ((_a = document.fonts) === null || _a === void 0 ? void 0 : _a.ready)
            document.fonts.ready.then(() => this.requestMeasure());`,
                  `if (!EditorView.fontsLoaded && ((_a = document.fonts) === null || _a === void 0 ? void 0 : _a.ready))
            document.fonts.ready.then(() => { EditorView.fontsLoaded = true; this.requestMeasure(); });`,
                ],
                [
                  // Every editor read its own scroll position, which lays out
                  // the page, when only the list around it was scrolled
                  `observers.scroll = view => {`,
                  `observers.scroll = (view, event) => {
    if (event.target && event.target != view.scrollDOM) return;`,
                ],
              ],
            },
          },
          {
            // The background parser only stopped for keyboard and mouse input,
            // so it took up to 100 ms at once while documents were scrolled,
            // and a third of that went into asking if there is any input
            test: /[\\/]@codemirror[\\/]language[\\/]dist[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  'let endTime = Date.now() + Math.min(this.chunkBudget, 100 /* Work.Slice */, deadline && !isInputPending ? Math.max(25 /* Work.MinSlice */, deadline.timeRemaining() - 5) : 1e9);',
                  'let endTime = Date.now() + Math.min(this.chunkBudget, 4);',
                ],
                [
                  'return isInputPending && isInputPending() || Date.now() > endTime;',
                  'return Date.now() >= endTime;',
                ],
                ['}, 100 /* Work.MinPause */);', '}, 10);'],
                [
                  // The colours of 100,000 characters below the visible part
                  // were prepared for every editor
                  'field.context.isDone(vpTo + 100000 /* Work.MaxParseAhead */))',
                  'field.context.isDone(vpTo + 5000))',
                ],
                [
                  '}, vpTo + (viewportFirst ? 0 : 100000 /* Work.MaxParseAhead */));',
                  '}, vpTo + (viewportFirst ? 0 : 5000));',
                ],
              ],
            },
          },
          {
            // Runs the shell inside the page, which Compass does not do. It
            // brings Babel and the shell API, more than half of the shell tab
            test: /[\\/]browser-repl[\\/]lib[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              from: 'require("./iframe-runtime")',
              to: '{}',
            },
          },
          {
            // Every print drew all earlier lines of the shell again
            test: /[\\/]browser-repl[\\/]lib[\\/]components[\\/]shell-output-line\.js$/,
            loader: replaceTextLoader,
            options: {
              from: 'class ShellOutputLine extends react_1.Component {',
              to: 'class ShellOutputLine extends react_1.PureComponent {',
            },
          },
          {
            // Emotion moves the styles that startup/warm-cache.js puts into
            // index.html to where they already are. That parses them again
            test: /[\\/]@emotion[\\/]sheet[\\/]dist[\\/]emotion-sheet\.(?:development\.)?esm\.js$/,
            loader: replaceTextLoader,
            options: {
              from: 'nodes.forEach(this._insertTag);',
              to: 'this.tags.push(...nodes);',
            },
          },
          {
            // Every printed object was an editor of its own
            test: /[\\/]browser-repl[\\/]lib[\\/]components[\\/]utils[\\/]syntax-highlight\.js$/,
            loader: replaceTextLoader,
            options: {
              from: 'compass_editor_1.CodemirrorInlineEditor, { readOnly: true, initialText: this.props.code, maxLines: Infinity, lineHeight: 24,',
              to: 'compass_editor_1.ReadOnlyCode, { text: this.props.code, lineHeight: 24,',
            },
          },
          {
            // Far away, a box in a diagram shows only its name, but all fields
            // were there too, only hidden. Now an empty block takes their place
            test: /[\\/]diagramming[\\/]dist[\\/]modelling\.es\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  'ze(XYn, { nodeId: d, nodeType: m, isHovering: J, fields: I })',
                  '(Nn || !measuredHeight ? ze("div", { style: { height: 16 + k5 * I.filter((f) => f.isVisible).length } }) : ze(XYn, { nodeId: d, nodeType: m, isHovering: J, fields: I }))',
                ],
                // The first time all boxes are drawn to measure them, also those
                // outside of the window
                [
                  `  isConnectable: A,
  data: { title: C, fields: I, borderVariant: v, disabled: D, variant: q }`,
                  `  isConnectable: A,
  height: measuredHeight,
  data: { title: C, fields: I, borderVariant: v, disabled: D, variant: q }`,
                ],
              ],
            },
          },
          {
            // Created a list for every token. Two lists take turns now
            test: /[\\/]@lezer[\\/]lr[\\/]dist[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              from: 'let newStacks = this.stacks = [];',
              to: 'let newStacks = this.stacks = this.spareStacks ?? []; while (newStacks.length) newStacks.pop(); this.spareStacks = stacks;',
            },
          },
          {
            // Waited at least 4 ms after every field when it made the schema, in a
            // hidden window up to a second: minutes for a collection with ids as
            // keys. Now it gives the window a turn every 12 ms, without a timer
            test: /[\\/]mongodb-schema[\\/]dist[\\/]util\.js$/,
            loader: replaceTextLoader,
            options: {
              from: `async function allowAbort(signal) {
    return new Promise((resolve, reject) => setTimeout(() => {
        if (signal?.aborted)
            return reject(signal?.reason || new Error('Operation aborted'));
        resolve();
    }));
}`,
              to: `let nextPause = 0;
async function allowAbort(signal) {
    if (!(performance.now() < nextPause)) {
        await new Promise((resolve) => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = () => {
                port1.close();
                resolve();
            };
            port2.postMessage(0);
        });
        nextPause = performance.now() + 12;
    }
    if (signal?.aborted)
        throw signal.reason || new Error('Operation aborted');
}`,
            },
          },
          {
            // Every value took two promises and a new path, 350 MB of garbage for
            // 300 fields, and a timer of at least 4 ms after every 1000 values.
            // Now it only gives the window a turn between two fields
            test: /[\\/]mongodb-schema[\\/]dist[\\/]schema-analyzer\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  `if (this.fieldAndTypeAnalysisCounter++ % util_1.ALLOW_ABORT_INTERVAL_COUNT === 0) {
            return (0, util_1.allowAbort)(this.options.signal);
        }
        return Promise.resolve();`,
                  `if (!(performance.now() < this.nextPause)) {
            return (0, util_1.allowAbort)(this.options.signal).then(() => {
                this.nextPause = performance.now() + 12;
            });
        }`,
                ],
                [
                  `const addToType = async (path, value, schema) => {
            await this.allowAbortDuringAnalysis();`,
                  `const addToType = (path, value, schema) => {`,
                ],
                [
                  `await addToType(path, v, type.types);`,
                  `addToType(path, v, type.types);`,
                ],
                [
                  `for (const [fieldName, v] of Object.entries(value)) {
                    await addToField(fieldName, [...path, fieldName], v, type.fields);
                }`,
                  `const fieldNames = Object.keys(value);
                for (let i = 0; i < fieldNames.length; i++) {
                    addToField(fieldNames[i], path, value[fieldNames[i]], type.fields);
                }`,
                ],
                [
                  `const addToField = async (fieldName, path, value, schema) => {
            await this.allowAbortDuringAnalysis();`,
                  `const addToField = (fieldName, parentPath, value, schema) => {`,
                ],
                [`path: path,`, `path: [...parentPath, fieldName],`],
                [
                  `await addToType(path, value, field.types);`,
                  `addToType(field.path, value, field.types);`,
                ],
                [
                  `await addToField(key, [key], doc[key], this.schemaAnalysisRoot.fields);`,
                  `if ((i & 31) === 0) {
                const pause = this.allowAbortDuringAnalysis();
                if (pause)
                    await pause;
            }
            addToField(key, ROOT_PATH, doc[key], this.schemaAnalysisRoot.fields);`,
                ],
                [
                  `type.values.pushSome(getCappedValue(`,
                  `type.values.pushOne(getCappedValue(`,
                ],
                // for...of makes an object for every step until the function is
                // optimized, which an async function with a pause inside rarely is
                [
                  `for (const key of Object.keys(doc)) {`,
                  `const keys = Object.keys(doc);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];`,
                ],
                [
                  `for (const v of value) {`,
                  `for (let i = 0; i < value.length; i++) {
                    const v = value[i];`,
                ],
                [
                  `class SchemaAnalyzer {`,
                  `const ROOT_PATH = [];
let uniqueNumbers = new Float64Array(0);
class SchemaAnalyzer {`,
                ],
                [
                  `    return value.charCodeAt(limit - 1) === value.codePointAt(limit - 1)
        ? value.slice(0, limit)
        : value.slice(0, limit - 1);`,
                  `    if (value.length <= limit)
        return value;
    const end = value.charCodeAt(limit - 1) === value.codePointAt(limit - 1) ? limit : limit - 1;
    // A slice keeps the whole text in memory, up to 16 MB for 100 characters
    return (' ' + value.slice(0, end)).slice(1);`,
                ],
                [
                  `    return new Set(type.values.map(extractStringValueFromBSON)).size;`,
                  `    const isNumber = type.name === 'Int32' || type.name === 'Double';
    const isDate = type.name === 'Date';
    const values = type.values;
    if (isNumber || isDate) {
        // Sorted in one reused buffer: a Set grows by copying itself ten times for 1000 values
        if (uniqueNumbers.length < values.length)
            uniqueNumbers = new Float64Array(values.length);
        for (let i = 0; i < values.length; i++) {
            // Dates are compared by the second, like the text of a date
            uniqueNumbers[i] = isNumber ? values[i].value : Math.floor(values[i].getTime() / 1000);
        }
        const sorted = uniqueNumbers.subarray(0, values.length).sort();
        let count = sorted.length ? 1 : 0;
        for (let i = 1; i < sorted.length; i++) {
            // NaN is sorted last and counts once, as in a Set
            if (sorted[i] !== sorted[i - 1] && (sorted[i] === sorted[i] || sorted[i - 1] === sorted[i - 1]))
                count++;
        }
        return count;
    }
    const unique = new Set();
    for (let i = 0; i < values.length; i++) {
        unique.add(extractStringValueFromBSON(values[i]));
    }
    return unique.size;`,
                ],
                [
                  `Object.prototype.toString.call(value).replace(/^\\[object (\\w+)\\]$/, '$1')`,
                  `(typeof value === 'string' ? 'String' : Array.isArray(value) ? 'Array' : Object.prototype.toString.call(value).slice(8, -1))`,
                ],
              ],
            },
          },
          {
            // Documents repeat the same field names and many short values. Each
            // one was built from an array of character codes, every time
            test: /[\\/]bson[\\/]lib[\\/]bson\.cjs$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  `    const latinBytes = [];
    for (let i = start; i < end; i++) {
        const byte = uint8array[i];
        if (byte > 127) {
            return null;
        }
        latinBytes.push(byte);
    }
    return String.fromCharCode(...latinBytes);
}`,
                  `    let hash = stringByteLength;
    for (let i = start; i < end; i++) {
        const byte = uint8array[i];
        if (byte > 127) {
            return null;
        }
        hash = (Math.imul(hash, 31) + byte) | 0;
    }
    const slot = (hash ^ (hash >>> 12)) & 4095;
    const known = shortStrings[slot];
    if (known.length === stringByteLength) {
        let i = 0;
        while (i < stringByteLength && known.charCodeAt(i) === uint8array[start + i]) {
            i++;
        }
        if (i === stringByteLength) {
            return known;
        }
    }
    return (shortStrings[slot] =
        typeof uint8array.latin1Slice === 'function'
            ? uint8array.latin1Slice(start, end)
            : String.fromCharCode.apply(null, uint8array.subarray(start, end)));
}
const shortStrings = new Array(4096).fill('');`,
                ],
                // Documents of a collection mostly have the same fields. Start
                // with a copy of the previous empty one instead of growing an
                // object field by field, and give arrays their exact size
                [
                  `value = new Date(new Long(lowBits, highBits).toNumber());`,
                  `value = new Date(highBits * 4294967296 + (lowBits >>> 0));`,
                ],
                [
                  `        const name = currentIsArray
`,
                  `        let name = currentIsArray
`,
                ],
                [
                  `function deserializeObject(buffer, index, options, isArray = false) {`,
                  `const frames = [];
function openFrame(prev, isArray, elementType, propertyName, functionString, lastIndex, raw, isPossibleDBRef, validationSetting, exactArrays) {
    const depth = prev === null ? 0 : prev.depth + 1;
    let frame = frames[depth];
    if (frame === undefined) {
        frame = frames[depth] = { depth, holdingDocument: null, elementType: 0, propertyName: null, functionString: null, lastIndex: 0, isArray: false, arrayIndex: 0, raw: false, isPossibleDBRef: null, validationSetting: false, prev: null, scratch: null, shapeKey: '', shape: null, fieldIndex: 0 };
    }
    frame.elementType = elementType;
    frame.propertyName = propertyName;
    frame.functionString = functionString;
    frame.lastIndex = lastIndex;
    frame.isArray = isArray;
    frame.arrayIndex = 0;
    frame.raw = raw;
    frame.isPossibleDBRef = isPossibleDBRef;
    frame.validationSetting = validationSetting;
    frame.prev = prev;
    frame.shapeKey = typeof propertyName === 'string' ? propertyName : prev === null ? '' : prev.shapeKey;
    frame.shape = null;
    frame.fieldIndex = 0;
    if (isArray) {
        frame.holdingDocument = exactArrays ? (frame.scratch ??= []) : [];
    }
    else {
        const shape = getShape(shapes, frame.shapeKey);
        frame.shape = shape;
        frame.holdingDocument = shape === null ? {} : Object.assign({}, shape.template);
    }
    return frame;
}
function closeFrame(frame, exactArrays) {
    let result = frame.holdingDocument;
    if (frame.isArray) {
        if (exactArrays) {
            const length = frame.arrayIndex;
            result = result.slice(0, length);
            if (length > 64) {
                frame.scratch = null;
            }
            else {
                frame.scratch.fill(null, 0, length);
            }
        }
    }
    else {
        result = finishObject(result, frame.shape, frame.fieldIndex, shapes, frame.shapeKey);
    }
    frame.holdingDocument = null;
    frame.shape = null;
    return result;
}
// Whole documents by the name of their first field, nested ones by their own name
const rootShapes = new Map();
const shapes = new Map();
// Documents with other fields than the one before cost more than they save.
// After too many of them, only every 200th document tries again
function getShape(map, key) {
    const shape = map.get(key);
    if (shape === undefined) {
        return null;
    }
    if (shape.score < 0) {
        if (++shape.skipped < 200) {
            return null;
        }
        shape.skipped = 0;
        shape.score = 8;
    }
    return shape;
}
function withoutShape(object, shape, count) {
    shape.score -= 2;
    const result = {};
    for (let i = 0; i < count; i++) {
        assignValue(result, shape.keys[i], object[shape.keys[i]]);
    }
    return result;
}
function finishObject(object, shape, fieldIndex, map, shapeKey) {
    if (shape !== null) {
        if (fieldIndex === shape.keys.length) {
            if (shape.score < 32) {
                shape.score++;
            }
            return object;
        }
        return withoutShape(object, shape, fieldIndex);
    }
    const known = map.get(shapeKey);
    if (known !== undefined && known.score < 0) {
        return object;
    }
    const keys = Object.keys(object);
    // Object.assign would set the prototype instead of this field
    if (keys.length > 4 && !Object.hasOwn(object, '__proto__')) {
        if (map.size >= 256) {
            map.clear();
        }
        const template = { ...object };
        for (let i = 0; i < keys.length; i++) {
            template[keys[i]] = null;
        }
        map.set(shapeKey, { keys, template, score: known === undefined ? 8 : known.score, skipped: 0 });
    }
    return object;
}
function deserializeObject(buffer, index, options, isArray = false) {`,
                ],
                [
                  `    const rootObject = isArray ? [] : {};
    let arrayIndex = 0;`,
                  `    const exactArrays = promoteValues === false;
    let shape = null;
    let rootShapeKey = null;
    let fieldIndex = 0;
    let rootObject = isArray ? [] : {};
    let arrayIndex = 0;`,
                ],
                [
                  `                    let result = completedFrame.holdingDocument;
                    switch`,
                  `                    let result = closeFrame(completedFrame, exactArrays);
                    switch`,
                ],
                [
                  `new Code(completedFrame.functionString, completedFrame.holdingDocument)`,
                  `new Code(completedFrame.functionString, result)`,
                ],
                [
                  `        let shouldValidateKey;
        if (currentFrame !== null) {`,
                  `        if (!currentIsArray) {
            if (currentFrame !== null) {
                if (currentFrame.shape !== null) {
                    const known = currentFrame.shape.keys[currentFrame.fieldIndex];
                    if (known === name) {
                        name = known;
                        currentFrame.fieldIndex++;
                    }
                    else {
                        currentDest = currentFrame.holdingDocument = withoutShape(currentDest, currentFrame.shape, currentFrame.fieldIndex);
                        currentFrame.shape = null;
                    }
                }
            }
            else if (rootShapeKey === null) {
                rootShapeKey = name;
                shape = getShape(rootShapes, name);
                if (shape !== null) {
                    if (shape.keys[0] === name) {
                        currentDest = rootObject = Object.assign({}, shape.template);
                        fieldIndex = 1;
                    }
                    else {
                        shape = null;
                    }
                }
            }
            else if (shape !== null) {
                const known = shape.keys[fieldIndex];
                if (known === name) {
                    name = known;
                    fieldIndex++;
                }
                else {
                    currentDest = rootObject = withoutShape(rootObject, shape, fieldIndex);
                    shape = null;
                }
            }
        }
        let shouldValidateKey;
        if (currentFrame !== null) {`,
                ],
                [
                  `const objectFrame = {
                    holdingDocument: {},
                    elementType: BSON_DATA_OBJECT,
                    propertyName: name,
                    functionString: null,
                    lastIndex: index + objectSize,
                    isArray: false,
                    arrayIndex: 0,
                    raw: false,
                    isPossibleDBRef: null,
                    validationSetting: shouldValidateKey,
                    prev: currentFrame
                };`,
                  `const objectFrame = openFrame(currentFrame, false, BSON_DATA_OBJECT, name, null, index + objectSize, false, null, shouldValidateKey, exactArrays);`,
                ],
                [
                  `const arrayFrame = {
                holdingDocument: [],
                elementType: BSON_DATA_ARRAY,
                propertyName: name,
                functionString: null,
                lastIndex: stopIndex,
                isArray: true,
                arrayIndex: 0,
                raw: arrayRaw,
                isPossibleDBRef: false,
                validationSetting: shouldValidateKey,
                prev: currentFrame
            };`,
                  `const arrayFrame = openFrame(currentFrame, true, BSON_DATA_ARRAY, name, null, stopIndex, arrayRaw, false, shouldValidateKey, exactArrays);`,
                ],
                [
                  `const scopeFrame = {
                holdingDocument: {},
                elementType: BSON_DATA_CODE_W_SCOPE,
                propertyName: name,
                functionString: functionString,
                lastIndex: _index + objectSize,
                isArray: false,
                arrayIndex: 0,
                raw: false,
                isPossibleDBRef: null,
                validationSetting: shouldValidateKey,
                prev: currentFrame
            };`,
                  `const scopeFrame = openFrame(currentFrame, false, BSON_DATA_CODE_W_SCOPE, name, functionString, _index + objectSize, false, null, shouldValidateKey, exactArrays);`,
                ],
                [
                  `    const object = rootObject;
    if (size`,
                  `    const object = isArray || rootShapeKey === null ? rootObject : finishObject(rootObject, shape, fieldIndex, rootShapes, rootShapeKey);
    if (size`,
                ],
              ],
            },
          },
          {
            // Read the computed style of every new stage, which laid out the whole
            // page each time, for a size and a flex-basis that are already known
            test: /[\\/]re-resizable[\\/]lib[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  `if (!this.resizable || !this.window) {
            return;
        }
        var computedStyle = this.window.getComputedStyle(this.resizable);
        this.setState({
            width: this.state.width`,
                  `if (!this.resizable || !this.window || (this.state.width && this.state.height)) {
            return;
        }
        var computedStyle = this.window.getComputedStyle(this.resizable);
        this.setState({
            width: this.state.width`,
                ],
              ],
            },
          },
          {
            // These providers passed a new object on every render, so each one
            // re-rendered every button, tooltip and document field below it
            test: /[\\/]@leafygreen-ui[\\/]leafygreen-provider[\\/]dist[\\/]esm[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  'o=r.contextDarkMode,t=r.setDarkMode;return e.createElement(u.Provider,{value:{contextDarkMode:o,setDarkMode:t}},n)',
                  'o=r.contextDarkMode,a=r.setDarkMode,i=t(function(){return{contextDarkMode:o,setDarkMode:a}},[o,a]);return e.createElement(u.Provider,{value:i},n)',
                ],
                [
                  'return e.createElement(m.Provider,{value:o},n)',
                  'o=t(function(){return o},[o.forceUseTopLayer]);return e.createElement(m.Provider,{value:o},n)',
                ],
                [
                  't=r.children;return e.createElement(g.Provider,{value:{popover:o}},t)',
                  'a=r.children,i=t(function(){return{popover:o}},[o]);return e.createElement(g.Provider,{value:i},a)',
                ],
              ],
            },
          },
          {
            // Every render of every tooltip trigger made two new debounced
            // functions. Make them when the mouse gets there
            test: /[\\/]@leafygreen-ui[\\/]tooltip[\\/]dist[\\/]esm[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  'function ne(e){var t=e.setState,',
                  'function lazyDebounce(e,t){var r;return function(n){(r||(r=E(e,t)))(n)}}function ne(e){var t=e.setState,',
                ],
                [
                  'onMouseEnter:E(function(r)',
                  'onMouseEnter:lazyDebounce(function(r)',
                ],
                [
                  'onMouseLeave:E(function(r)',
                  'onMouseLeave:lazyDebounce(function(r)',
                ],
              ],
            },
          },
          {
            // Every closed tooltip measured its position, which lays out the
            // page. Do that when an open one asks for it
            test: /[\\/]@leafygreen-ui[\\/]popover[\\/]dist[\\/]esm[\\/]index\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  'function Ot(t,n){var r=e(function(){return function(t,n){',
                  'function Ot(t,n){return e(function(){var c,f=function(t,n){',
                ],
                [
                  '}(t,n)},[t,n]);return g(r)}',
                  '};return{get position(){return c||(c=f(t,n))}}},[t,n])}',
                ],
                ['referenceElPos:xt}', 'referenceElPos:xt.position}'],
                [
                  // Closed tooltips also kept the whole positioning engine
                  // running. Until the first opening only the placeholder
                  // is needed
                  'Ft.displayName="Popover";',
                  'Ft.displayName="Popover";var lazyPopover=t.forwardRef(function(n,e){var r=t.useRef(!1);return n.active&&(r.current=!0),r.current?t.createElement(Ft,Object.assign({},n,{ref:e})):t.createElement("span",{className:At})});lazyPopover.displayName="Popover";',
                ],
                ['Ft as Popover,', 'lazyPopover as Popover,'],
                ['Ft as default,', 'lazyPopover as default,'],
              ],
            },
          },
          {
            // Joining the same class names put their full CSS together again on
            // every render, 11% of all garbage
            test: /[\\/]@emotion[\\/]css[\\/]create-instance[\\/]dist[\\/]emotion-css-create-instance\.esm\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  'cache.compat = true;',
                  'cache.compat = true;\n  var merged = new Map();',
                ],
                [
                  'return merge(cache.registered, css, classnames(args));',
                  `var className = classnames(args);
    var result = merged.get(className);
    if (result === undefined) {
      result = merge(cache.registered, css, className);
      if (merged.size >= 5000) merged.clear();
      merged.set(className, result);
    }
    return result;`,
                ],
                [
                  'cache.inserted = {};',
                  'cache.inserted = {};\n      merged.clear();',
                ],
              ],
            },
          },
          {
            // The same styles are hashed again on every render
            test: /[\\/]@emotion[\\/]hash[\\/]dist[\\/]emotion-hash\.esm\.js$/,
            loader: replaceTextLoader,
            options: {
              from: 'export { murmur2 as default };',
              to: `var hashes = new Map();
function cachedMurmur2(str) {
  var hash = hashes.get(str);
  if (hash === undefined) {
    hash = murmur2(str);
    if (hashes.size >= 5000) hashes.clear();
    hashes.set(str, hash);
  }
  return hash;
}
export { cachedMurmur2 as default };`,
            },
          },
          {
            // Schema analysis: replace a sample in place instead of moving
            // up to 10,000 array entries for each value. The order of the
            // samples is not used. pushSome() creates an arguments object for
            // every value, 28 bytes each: pushOne() takes the one sample directly
            test: /[\\/]reservoir[\\/]reservoir\.js$/,
            loader: replaceTextLoader,
            options: {
              replacements: [
                [
                  'reservoir.splice(randomIndex, 1);',
                  'reservoir[randomIndex] = sample; return;',
                ],
                [
                  `targetArray.pushSome = function() {`,
                  `targetArray.pushOne = function(sample) {
				this.length = Math.min(this.length, reservoirSize);
				addSample.call(this, sample);
				return this.length;
			};

			targetArray.pushSome = function() {`,
                ],
              ],
            },
          },
          {
            include: path.resolve(
              __dirname,
              '../compass-components/src/index.ts'
            ),
            resolve: { alias: { '@mongodb-js/diagramming$': false } },
          },
          {
            include: path.resolve(
              __dirname,
              '../compass-connections/src/components/connection-modal.tsx'
            ),
            resolve: {
              alias: {
                '@mongodb-js/connection-form$': path.resolve(
                  __dirname,
                  'src/app/lazy-connection-form.tsx'
                ),
              },
            },
          },
          {
            include: path.resolve(__dirname, '../compass-data-modeling/src'),
            // Loaded at startup, which must not load the diagram library
            exclude: path.resolve(
              __dirname,
              '../compass-data-modeling/src/services/data-model-storage-electron.tsx'
            ),
            resolve: {
              alias: {
                '@mongodb-js/compass-components$': path.resolve(
                  __dirname,
                  'src/app/diagram-components.ts'
                ),
              },
            },
          },
        ],
      },
      resolve: {
        alias: {
          '@mongodb-js/atlas-local': false,
          // Only used by the shell worker. This copy contained the TypeScript
          // compiler and never ran (10 MB)
          '@mongodb-js/mongodb-ts-autocomplete$': false,
          '@mongodb-js/compass-assistant$': disabledAI,
          '@mongodb-js/compass-generative-ai$': disabledAI,
          '@mongodb-js/compass-generative-ai/provider$': disabledAI,
          '@mongodb-js/mock-data-generator$': disabledAI,
          './settings/gen-ai-settings$': disabledAI,
          '../mock-data-generator-modal/mock-data-generator-modal$': disabledAI,
          '../components/mock-data-generator-modal/utils$': disabledAI,
        },
      },
      plugins: [
        new webpack.DefinePlugin({
          'process.env.COMPASS_DISABLE_AI': '"1"',
          'process.env.COMPASS_DISABLE_INSIGHTS': '"1"',
          'process.env.COMPASS_DISABLE_TELEMETRY': '"1"',
          'process.env.MONGOSH_VERSION': JSON.stringify(mongoshVersion()),
        }),
        new webpack.EnvironmentPlugin(hadronEnvConfig),
        ...compileOnlyPlugins,
      ],
    }),
  ];
};
