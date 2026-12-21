'use strict';

const babel = require('@babel/core');

module.exports = function reactCompilerLoader(source, inputSourceMap) {
  const callback = this.async();
  const filename = this.resourcePath;
  const ts = /\.tsx?$/.test(filename);
  const jsx = !filename.endsWith('.ts');

  babel.transformAsync(source, {
    filename,
    babelrc: false,
    configFile: false,
    sourceMaps: this.sourceMap,
    inputSourceMap: inputSourceMap ?? undefined,
    parserOpts: {
      plugins: [
        ['decorators', { decoratorsBeforeExport: true }],
        ...(ts ? ['typescript'] : []),
        ...(jsx ? ['jsx'] : []),
      ],
    },
    plugins: [[require.resolve('babel-plugin-react-compiler'), { target: '18' }]],
  }).then(
    (result) => callback(null, result.code, result.map),
    (error) => callback(error)
  );
};
