'use strict';
// Builds the worker that runs the embedded shell from the sources in
// @mongosh/node-runtime-worker-thread, with tsrs instead of the TypeScript compiler.
// usage: node shell-worker/build.js [output folder]
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const esbuild = require('esbuild');

const packageDir = (name) => {
  const folder = require.resolve
    .paths(name)
    .map((modules) => path.join(modules, name))
    .find((candidate) => fs.existsSync(path.join(candidate, 'package.json')));
  if (!folder) throw new Error(`${name} is not installed`);
  return folder;
};
const formatterOnly = process.argv[2] === '--formatter-only';
const outdir = path.resolve(
  (formatterOnly ? undefined : process.argv[2]) ??
    path.join(__dirname, '..', 'build', 'shell-worker')
);
const types = path.join(outdir, 'completions', 'types');

const replace = (filter, file) => ({
  name: `replace ${filter}`,
  setup: (build) =>
    build.onResolve({ filter }, () => ({ path: path.join(__dirname, file) })),
});

const options = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  minify: true,
  // Class names are part of the shell API
  keepNames: true,
  // The tsrs client is an ES module and looks at its own location
  define: { 'import.meta.url': '__importMetaUrl' },
  banner: {
    js: "const __importMetaUrl = require('url').pathToFileURL(__filename).href;",
  },
  legalComments: 'none',
  mainFields: ['main', 'module'],
  conditions: ['require', 'node'],
  external: [
    'electron',
    'mongodb-client-encryption',
    'kerberos',
    'snappy',
    'interruptor',
    'os-dns-native',
    'system-ca',
    '@aws-sdk/client-sts',
    'cpu-features',
    './crypto/build/Release/sshcrypto.node',
    // Built below as a file of its own, see babel-loader.js
    './async-rewriter-babel.js',
  ],
  plugins: [
    replace(/^@mongodb-js\/ts-autocomplete$/, 'ts-autocomplete.ts'),
    replace(/^\.\/cdt-analyser$/, 'cdt-analyser.ts'),
    // 3.6 MB of type definitions, written to disk below
    replace(/^\.\/types\/autocomplete-types$/, 'no-types.ts'),
    replace(/^browserslist$/, 'no-browserslist.ts'),
    // Babel is only loaded for code the small rewriter does not cover
    replace(/^@mongosh\/async-rewriter2$/, 'async-rewriter.ts'),
    {
      // Same change as in webpack.config.js
      name: 'pool timer',
      setup: (build) =>
        build.onLoad(
          { filter: /mongodb\/lib\/cmap\/connection_pool\.js$/ },
          ({ path: file }) => {
            const from = 'minPoolSizeCheckFrequencyMS ?? 100,';
            const source = fs.readFileSync(file, 'utf8');
            if (!source.includes(from))
              throw new Error('The pool timer of the driver has changed');
            return {
              contents: source.replace(
                from,
                'minPoolSizeCheckFrequencyMS ?? 10000,'
              ),
              loader: 'js',
            };
          }
        ),
    },
  ],
  logLevel: 'error',
  metafile: true,
};

async function buildFormatter() {
  // The renderer's synchronous formatting paths load this module externally.
  const formatter = path.join(outdir, '..', 'formatter');
  await esbuild.build({
    ...options,
    entryPoints: [require.resolve('@wasm-fmt/oxc_fmt/node')],
    outfile: path.join(formatter, 'index.js'),
    plugins: [],
  });
  fs.copyFileSync(
    require.resolve('@wasm-fmt/oxc_fmt/wasm'),
    path.join(formatter, 'oxc_fmt_bg.wasm')
  );
}

async function main() {
  if (formatterOnly) {
    await buildFormatter();
    return;
  }
  const worker = packageDir('@mongosh/node-runtime-worker-thread');
  const autocomplete = packageDir('@mongodb-js/mongodb-ts-autocomplete');
  const { default: getTsrsExecutable } = await import(
    url.pathToFileURL(path.join(packageDir('tsrs'), 'lib', 'getExePath.js'))
      .href
  );
  const tsrsExecutable = getTsrsExecutable({
    fs,
    module: require('node:module'),
    path,
    url,
  });
  fs.rmSync(outdir, { recursive: true, force: true });
  fs.mkdirSync(types, { recursive: true });
  const { metafile } = await esbuild.build({
    ...options,
    entryPoints: [path.join(worker, 'src', 'worker-runtime.ts')],
    outfile: path.join(outdir, 'worker-main.js'),
  });
  await buildFormatter();
  await esbuild.build({
    ...options,
    metafile: false,
    entryPoints: [
      path.join(
        packageDir('@mongosh/async-rewriter2'),
        'lib',
        'async-writer-babel.js'
      ),
    ],
    outfile: path.join(outdir, 'babel-rewriter.js'),
    plugins: [replace(/^browserslist$/, 'no-browserslist.ts')],
  });
  fs.copyFileSync(
    path.join(__dirname, 'babel-loader.js'),
    path.join(outdir, 'async-rewriter-babel.js')
  );
  fs.copyFileSync(
    path.join(__dirname, 'worker-loader.js'),
    path.join(outdir, 'worker-runtime.js')
  );
  const compiler = Object.keys(metafile.inputs).filter((file) =>
    /node_modules\/typescript\//.test(file)
  );
  if (compiler.length)
    throw new Error(
      `The TypeScript compiler is still bundled: ${compiler.join(', ')}`
    );

  const tsrsDir = path.dirname(tsrsExecutable);
  const executableName = process.platform === 'win32' ? 'tsrs.exe' : 'tsrs';
  const executablePath = path.join(outdir, 'completions', executableName);
  fs.copyFileSync(tsrsExecutable, executablePath);
  fs.chmodSync(executablePath, 0o755);
  for (const file of fs.readdirSync(tsrsDir)) {
    if (/^(LICENSE|NOTICE\.txt|lib\.(?:.*\.)?d\.ts)$/.test(file)) {
      fs.copyFileSync(
        path.join(tsrsDir, file),
        path.join(outdir, 'completions', file)
      );
    }
  }

  const { default: definitions } = require(
    path.join(autocomplete, 'dist', 'types', 'autocomplete-types.js')
  );
  for (const [name, code] of Object.entries(definitions)) {
    if (typeof code !== 'string' || name.startsWith('@types/node/')) continue;
    const file = name.startsWith('/')
      ? path.join(types, name)
      : path.join(types, 'node_modules', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      code.replace(/(from\s+)'\/([^'/]+)\.ts'/g, "$1'./$2.ts'")
    );
  }
  // The shell API refers to the types of Node.js, which take 37 MB while someone
  // types. Only the names are useful in the shell
  const node = path.join(types, 'node_modules', '@types', 'node');
  fs.mkdirSync(node, { recursive: true });
  fs.copyFileSync(
    path.join(__dirname, 'node-globals.d.ts'),
    path.join(node, 'index.d.ts')
  );
  fs.writeFileSync(
    path.join(types, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2022',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        lib: ['es2023'],
        types: [],
        allowJs: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        singleThreaded: true,
      },
      files: ['main.ts', 'current-globals.ts'],
    })
  );
  // eslint-disable-next-line no-console
  console.log(
    `shell worker: ${(
      fs.statSync(path.join(outdir, 'worker-main.js')).size / 1e6
    ).toFixed(1)} MB`
  );
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exitCode = 1;
});
