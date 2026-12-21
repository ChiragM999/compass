'use strict';
// Runs a packaged app once with a throwaway profile and ships the V8 code cache
// that launch leaves behind, so the first launch after an update is fast too.
// usage: node startup/warm-cache.js <executable> [extra app arguments]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const [executable, ...extraArgs] = process.argv.slice(2);
const buildDir = path.join(
  path.dirname(path.resolve(executable)),
  'resources',
  'app',
  'build'
);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'compass-warm-cache-'));
const cacheRoot = path.join(temporary, 'cache', 'mongodb-compass-fast');
const target = path.join(buildDir, 'code-cache');
const expected = fs
  .readFileSync(path.join(buildDir, 'index.html'), 'utf8')
  .match(/data-files="([^"]+)"/)[1]
  .split(',')
  .concat('main.js', 'worker-main.js')
  .map((name) => `${name}.cache`)
  .concat('styles.html');

fs.rmSync(target, { recursive: true, force: true });
const app = spawn(
  path.resolve(executable),
  [`--user-data-dir=${path.join(temporary, 'profile')}`, ...extraArgs],
  {
    stdio: 'ignore',
    env: {
      ...process.env,
      COMPASS_WARM_CACHE: '1',
      XDG_CACHE_HOME: path.join(temporary, 'cache'),
      MONGODB_COMPASS_TEST_LOG_DIR: path.join(temporary, 'logs'),
    },
  }
);
const deadline = Date.now() + 60_000;
const timer = setInterval(() => {
  const [key] = fs.existsSync(cacheRoot) ? fs.readdirSync(cacheRoot) : [];
  const saved = key ? fs.readdirSync(path.join(cacheRoot, key)) : [];
  const done = expected.every((name) => saved.includes(name));
  if (!done && Date.now() < deadline && app.exitCode === null) return;
  clearInterval(timer);
  const finish = () => {
    if (done) {
      const styles = path.join(cacheRoot, key, 'styles.html');
      const indexPath = path.join(buildDir, 'index.html');
      const index = fs.readFileSync(indexPath, 'utf8');
      const css = fs.readFileSync(styles, 'utf8');
      fs.rmSync(styles);
      fs.writeFileSync(
        indexPath,
        index.replace(
          '<script defer="defer" src="fast-loader.js"',
          (script) => css + script
        )
      );
      fs.cpSync(cacheRoot, target, { recursive: true });
    } else {
      process.exitCode = 1;
    }
    fs.rmSync(temporary, {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
    // eslint-disable-next-line no-console
    console.log(
      done ? `code cache shipped: ${saved.length} files` : 'no code cache'
    );
  };
  if (app.exitCode === null) {
    app.once('exit', finish);
    app.kill();
  } else {
    finish();
  }
}, 500);
