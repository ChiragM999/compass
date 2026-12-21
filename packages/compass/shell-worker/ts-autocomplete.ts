// Replaces @mongodb-js/ts-autocomplete in the shell worker. That package loads the
// JavaScript TypeScript compiler into the worker (about 120 MB, 0.8 s for the first
// suggestion); this one asks a tsrs process that only runs while someone types.
import path from 'node:path';
import { API } from 'tsrs/async';
import type { Snapshot } from 'tsrs/async';
import { createFileSystemLayer } from 'tsrs/fs';

type CompletionKind = 'method' | 'property' | 'other';

type Filter = (options: {
  trigger: string;
  kind: CompletionKind;
  name: string;
}) => boolean;

export type AutoCompletion = {
  result: string;
  name: string;
  kind: CompletionKind;
};

// Written by build.js: the tsrs executable, its lib files and the type definitions
// of the shell API. Everything that depends on the connected database stays in
// memory and is sent as a layer on top of these files.
const root = path.join(__dirname, 'completions');
const configFile = path.join(root, 'types', 'tsconfig.json');
const mainFile = path.join(root, 'types', 'main.ts');

const IDLE_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 3_000;

// LSP CompletionItemKind
const KINDS = new Map<number, CompletionKind>([
  [2, 'method'],
  [5, 'property'],
  [10, 'property'],
]);

// The definitions import each other as '/mql.ts'
export function toRelativeImports(code: string) {
  return code.replace(/(from\s+)'\/([^'/]+)\.ts'/g, "$1'./$2.ts'");
}

// Compass runs this in a web worker, where timers are numbers without unref()
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('tsrs timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

class Server {
  private api = new API({
    cwd: path.dirname(configFile),
    tsserverPath: path.join(
      root,
      process.platform === 'win32' ? 'tsrs.exe' : 'tsrs'
    ),
  });
  private snapshot: Snapshot | undefined;

  async complete(files: Map<string, string>, changed: string[]) {
    // Not snapshot.update(): tsrs 7.1.0 checks the new position against the old
    // text there and panics. Unchanged files are still reused
    const snapshot = await this.api.createSnapshot({
      openProjects: [configFile],
      fileSystem: createFileSystemLayer([...files]),
      fileNotifications: { changed },
      // Would suggest the exports of every Node.js module
      userPreferences: { includeCompletionsForModuleExports: false },
    });
    await this.snapshot?.dispose();
    this.snapshot = snapshot;
    const completions = await snapshot
      .getConfiguredProject(configFile)
      ?.languageService.getCompletionsAtPosition(
        mainFile,
        files.get(mainFile)?.length ?? 0
      );
    return completions?.entries ?? [];
  }

  async close() {
    await this.api.close();
  }
}

export default class Autocompleter {
  private filter: Filter;
  private files = new Map<string, string>();
  private changed = new Set<string>();
  private server: Server | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor({ filter }: { filter?: Filter } = {}) {
    this.filter = filter ?? (() => true);
  }

  updateCode = (definitions: Record<string, string | boolean>) => {
    for (const [name, code] of Object.entries(definitions)) {
      if (typeof code !== 'string') continue;
      const file = path.join(path.dirname(configFile), name);
      const text = file === mainFile ? code : toRelativeImports(code);
      if (this.files.get(file) === text) continue;
      this.files.set(file, text);
      this.changed.add(file);
    }
  };

  listFiles = () => [...this.files.keys()];

  autocomplete(code: string): Promise<AutoCompletion[]> {
    const result = this.queue.then(() => this.run(code));
    this.queue = result;
    return result;
  }

  private async run(code: string): Promise<AutoCompletion[]> {
    this.updateCode({ '/main.ts': code });
    clearTimeout(this.idleTimer);
    const isNewServer = !this.server;
    const server = (this.server ??= new Server());
    const changed = isNewServer ? this.listFiles() : [...this.changed];
    this.changed.clear();
    try {
      const entries = await withTimeout(
        server.complete(this.files, changed),
        REQUEST_TIMEOUT_MS
      );
      this.idleTimer = setTimeout(() => this.stop(), IDLE_TIMEOUT_MS);
      return this.toCompletions(code, entries);
    } catch (error) {
      // Suggestions are optional: start over with the next key press
      // eslint-disable-next-line no-console
      console.warn('Shell suggestions failed', error);
      this.stop();
      return [];
    }
  }

  private stop() {
    const server = this.server;
    this.server = undefined;
    server?.close().catch(() => {
      // Already gone
    });
  }

  private toCompletions(
    code: string,
    entries: readonly { name: string; kind?: number; insertText?: string }[]
  ) {
    const trigger =
      /[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.exec(code)?.[0] ?? '';
    const prefix = code.slice(0, code.length - trigger.length);
    return entries.flatMap(({ name: label, kind: lspKind, insertText }) => {
      // Optional properties are labelled 'status?'
      const name = label.replace(/\?$/, '');
      // Marked as internal, which tsrs does not hide
      if (name === '_instanceState') return [];
      const kind = KINDS.get(lspKind ?? 0) ?? 'other';
      if (!this.filter({ trigger, kind, name })) return [];
      const result =
        insertText && insertText !== name
          ? prefix.slice(0, -1) + insertText.replace(/^\??\.?(?=\[)/, '')
          : prefix + name;
      return [{ result, name, kind }];
    });
  }
}
