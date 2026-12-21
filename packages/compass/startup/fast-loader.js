'use strict';
/* eslint-env browser */
// Chromium keeps no V8 code cache for file:// scripts, so without this every
// launch compiles the whole renderer bundle again. Runs the same bundles through
// vm.Script with a cache, after the loading placeholder has painted.
(() => {
  const fs = require('fs');
  const path = require('path');
  const { fileURLToPath, pathToFileURL } = require('url');
  const { ipcRenderer } = require('electron');

  const buildDir = path.dirname(fileURLToPath(document.currentScript.src));
  const files = document.currentScript.dataset.files.split(',');
  const codeCache = require(path.join(buildDir, 'code-cache.js'));
  const pending = [];
  // The main process opens the first window before it has finished its own start
  const windowReady = ipcRenderer.invoke('compass:window-ready');
  const stats = (window.__compassFast = { hits: 0, misses: 0 });
  let saveTimer;

  const saveNext = () => {
    const item = pending.shift();
    if (!item) return;
    codeCache.save(...item);
    requestIdleCallback(saveNext);
  };

  const compile = (name) => {
    const file = path.join(buildDir, name);
    const { script, hit } = codeCache.compile(
      name,
      fs.readFileSync(file, 'utf8'),
      pathToFileURL(file).href
    );
    if (hit) {
      stats.hits++;
    } else {
      stats.misses++;
      pending.push([name, script]);
      // Functions compiled lazily during startup have to end up in the cache too
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => requestIdleCallback(saveNext), 2500);
    }
    return script;
  };

  // Chunks that webpack or Rspack load on first use would miss the cache as well: run
  // them the same way and report back like a script element does
  const appendChild = document.head.appendChild;
  document.head.appendChild = function (node) {
    if (
      node instanceof HTMLScriptElement &&
      (node.dataset.webpack ?? node.dataset.rspack)
    ) {
      try {
        const file = fileURLToPath(node.src);
        if (path.dirname(file) === buildDir) {
          const script = compile(path.basename(file));
          setTimeout(() => {
            try {
              script.runInThisContext();
            } finally {
              node.onload?.(new Event('load'));
            }
          }, 0);
          return node;
        }
      } catch {
        // Let the browser load it and report the error
      }
    }
    return appendChild.call(this, node);
  };

  // Emotion builds the CSS rules of every component from JavaScript, one at a time.
  // startup/warm-cache.js records them and puts them into index.html, where Emotion
  // recognizes them by the names in the attribute, as after server rendering
  if (process.env.COMPASS_WARM_CACHE) {
    const recorded = new Map();
    const { insertRule } = CSSStyleSheet.prototype;
    CSSStyleSheet.prototype.insertRule = function (rule, index) {
      const key = this.ownerNode?.dataset.emotion;
      if (key) {
        const names = Array.from(
          rule.matchAll(new RegExp(`\\.${key}-([\\w-]+)`, 'g')),
          ([, name]) => name
        );
        const [, animation] = /^@keyframes animation-([\w-]+)/.exec(rule) ?? [];
        if (animation) names.push(animation);
        const { ids, rules } = recorded.get(key) ?? {
          ids: new Set(),
          rules: [],
        };
        if (names.length) {
          names.forEach((name) => ids.add(name));
          rules.push(rule);
          recorded.set(key, { ids, rules });
        }
      }
      return insertRule.call(this, rule, index);
    };
    setTimeout(() => {
      codeCache.saveStyles(
        Array.from(
          recorded,
          ([key, { ids, rules }]) =>
            `<style data-emotion="${[key, ...ids].join(' ')}">${rules.join(
              ''
            )}</style>`
        ).join('')
      );
    }, 2000);
  }

  // Otherwise the first text waits for them: the browser asks for a font only when
  // the layout needs it
  for (const weight of [400, 500, 600]) {
    void document.fonts.load(`${weight} 13px "Euclid Circular A"`);
  }

  // Everything the first screen shows. Asked before the application runs, the
  // answers are there when it has run, and it draws the screen once instead of
  // first without them. application.tsx asks itself for what is missing here
  const askStartAnswers = () => {
    const ask = (channel, ...args) =>
      ipcRenderer.invoke(channel, ...args).catch(() => undefined);
    window.compassStartAnswers = {
      connections: ask('ConnectionStorage.loadAll', {}),
      folderOrganization: ask('FolderStorage.load', {}),
      autoConnectPreferences: ask(
        'compass:get-window-auto-connect-preferences'
      ),
      isSecretStorageAvailable: ask(
        'compass:check-secret-storage-is-available'
      ),
    };
  };

  let started = false;
  const start = async () => {
    if (started) return;
    started = true;
    const scripts = files.map(compile);
    await windowReady;
    askStartAnswers();
    for (const script of scripts) {
      script.runInThisContext();
    }
  };
  // Compass shows its window on the first paint, which the bundle would block
  requestAnimationFrame(() => setTimeout(start, 0));
  setTimeout(start, 250);
})();
