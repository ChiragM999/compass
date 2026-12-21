'use strict';
// Turns imports of `lodash` into imports of its single functions. The package
// is one big file, so one import of it bundles all of it, once per process.
const lodash = require('lodash');

const load = (names) =>
  `{ ${names
    .map((name) => {
      if (typeof lodash[name] !== 'function') {
        throw new Error(`lodash has no function "${name}"`);
      }
      return `${name}: require('lodash/${name}')`;
    })
    .join(', ')} }`;

module.exports = function singleLodashFunctions(source) {
  const result = source
    .replace(/^import \{([^}]*)\} from 'lodash';/gm, (_all, list) =>
      list
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean)
        .map((name) => {
          const [imported, local = imported] = name.split(/\s+as\s+/);
          load([imported]);
          return `import ${local} from 'lodash/${imported}';`;
        })
        .join(' ')
    )
    .replace(
      /^(import _ from |const (_|\{[^}]*\}) = require\()'lodash'\)?;/gm,
      (all) => {
        const named = all.match(/\{([^}]*)\}/);
        const names = named
          ? named[1].split(',').map((name) => name.trim())
          : Array.from(source.matchAll(/\b_\s*\.(\w+)/g), (match) => match[1]);
        const local = named ? named[0] : '_';
        return `const ${local} = ${load(Array.from(new Set(names)).filter(Boolean))};`;
      }
    );
  if (/(from |require\()'lodash'/.test(result)) {
    throw new Error(`Cannot split the lodash import in ${this.resourcePath}`);
  }
  return result;
};
