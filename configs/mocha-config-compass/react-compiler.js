'use strict';
const fs = require('fs');
const path = require('path');
const Module = require('module');

const packagesDirPath = path.resolve(__dirname, '..', '..', 'packages');

function compile(filename) {
  // Only installed in the monorepo root, same as for the app build
  const { transformSync } = require('@babel/core');
  const { code } = transformSync(fs.readFileSync(filename, 'utf8'), {
    filename,
    babelrc: false,
    configFile: false,
    sourceMaps: 'inline',
    parserOpts: {
      plugins: [
        ['decorators', { decoratorsBeforeExport: true }],
        'typescript',
        ...(filename.endsWith('.tsx') ? ['jsx'] : []),
      ],
    },
    plugins: [
      [require.resolve('babel-plugin-react-compiler'), { target: '18' }],
    ],
  });
  return code;
}

/** Loads a second copy of one module, compiled like in the app build. */
function requireWithReactCompiler(filename) {
  const compiled = new Module(filename, module);
  compiled.filename = filename;
  compiled.paths = Module._nodeModulePaths(path.dirname(filename));
  const tsNode = process[Symbol.for('ts-node.register.instance')];
  compiled._compile(tsNode.compile(compile(filename), filename), filename);
  return compiled.exports;
}

/** Compiles all sources, but not the specs. Has to run before ts-node/register. */
function register() {
  const load = Module._extensions['.js'];
  for (const extension of ['.ts', '.tsx']) {
    Module._extensions[extension] = (mod, filename) => {
      const [, folder] = path
        .relative(packagesDirPath, filename)
        .split(path.sep);
      if (folder !== 'src' || /\.(spec|test|d)\.tsx?$/.test(filename)) {
        return load(mod, filename);
      }
      mod._compile(compile(filename), filename);
    };
  }
}

module.exports = { register, requireWithReactCompiler };
