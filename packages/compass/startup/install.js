'use strict';
// Runs after webpack: points build/index.html at the caching loader and copies
// both loaders into build/ with an id that changes whenever the bundles change.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const buildDir = path.resolve(__dirname, '..', 'build');
const indexPath = path.join(buildDir, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
const scriptTag = /<script defer="defer" src="([^"]+)"><\/script>/g;
const files = Array.from(html.matchAll(scriptTag), (match) => match[1]);
if (files.length < 2) {
  throw new Error(
    `Expected bundle scripts in ${indexPath}, found ${files.length}`
  );
}

const hash = crypto.createHash('sha256');
for (const name of fs.readdirSync(buildDir).sort()) {
  if (
    /\.js$/.test(name) &&
    !/^(main-fast|early-window|fast-loader|code-cache|warm-shell)\.js$/.test(
      name
    )
  ) {
    hash.update(name).update(fs.readFileSync(path.join(buildDir, name)));
  }
}
const shellWorker = path.join(buildDir, 'shell-worker', 'worker-main.js');
if (fs.existsSync(shellWorker)) {
  hash.update(fs.readFileSync(shellWorker));
}
const buildId = hash.digest('hex').slice(0, 12);

for (const name of [
  'main-fast.js',
  'early-window.js',
  'fast-loader.js',
  'code-cache.js',
  'warm-shell.js',
]) {
  const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
  fs.writeFileSync(
    path.join(buildDir, name),
    source.replace('__BUILD_ID__', buildId)
  );
}
fs.cpSync(
  path.join(__dirname, 'dictionaries'),
  path.join(buildDir, 'dictionaries'),
  { recursive: true }
);
fs.writeFileSync(
  indexPath,
  html
    .replace(scriptTag, '')
    .replace(
      '</head>',
      `<script defer="defer" src="fast-loader.js" data-files="${files.join(
        ','
      )}"></script></head>`
    )
);
// eslint-disable-next-line no-console
console.log(
  `startup loader installed: ${files.length} bundles, build ${buildId}`
);
