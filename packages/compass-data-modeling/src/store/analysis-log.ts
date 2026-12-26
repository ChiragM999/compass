export const ANALYSIS_PHASES = [
  { label: 'Load samples', progress: 'Loading samples' },
  { label: 'Read fields', progress: 'Reading fields' },
  { label: 'Find links', progress: 'Finding links' },
  { label: 'Arrange boxes', progress: 'Arranging boxes' },
  { label: 'Save', progress: 'Saving' },
];

export const PROBLEM_REASONS = {
  __proto__: null,
  permission: 'No permission to read this collection. Left out of the diagram.',
  sample: 'Could not load a sample. Left out of the diagram.',
  schema: 'Could not read fields. Left out of the diagram.',
  indexes: 'Could not read indexes. Links to this collection may be missing.',
  lookup: 'Lookup failed. Links to this collection may be missing.',
  timeout: 'Lookup took longer than 10 s. Links to it may be missing.',
  linkDeadline:
    'Link checks reached the time limit. Links to this collection may be missing.',
  readTimeout:
    'No answer from the server within 60 s. Left out of the diagram.',
  allDocumentsTimeout:
    'Reading took longer than 5 minutes. Left out of the diagram. Use a fixed number instead.',
};

export type AnalysisProblemReason = Exclude<
  keyof typeof PROBLEM_REASONS,
  '__proto__'
>;

export function describeAnalysisProblem(reason: AnalysisProblemReason): string {
  const detail = PROBLEM_REASONS[reason];
  return detail.endsWith('Left out of the diagram.')
    ? `${detail} Use Add collections to try again later.`
    : detail;
}

export type AnalysisLogLine = {
  sequence: number;
  time: number;
  text: string;
  slow: boolean;
  problem: boolean;
  hint?: boolean;
};

export type AnalysisPhase = {
  started: number;
  ended?: number;
  count: number;
  total?: number;
  detail?: string;
};

export type AnalysisWork = {
  name: string;
  started: number;
  detail: string;
  waitingSince?: number;
};

export type AnalysisLog = {
  id: string;
  mode: 'create' | 'add';
  phase: number;
  phases: AnalysisPhase[];
  started: number;
  ended?: number;
  outcome: 'running' | 'finished' | 'failed' | 'canceled';
  save: 'pending' | 'saving' | 'saved' | 'failed';
  diagramId?: string;
  failure?: string;
  collections: number;
  links: number;
  queries: number;
  skipped: number;
  slow: number;
  hints: number;
  active: AnalysisWork[];
  problems: { name: string; reason: AnalysisProblemReason }[];
  lines: AnalysisLogLine[];
  notableLines: AnalysisLogLine[];
  notableDropped: number;
  recent: string[];
};

const LOG_LIMIT = 1000;
const NOTABLE_LIMIT = 500;

export class AnalysisRun {
  readonly controller = new AbortController();
  readonly work = new Map<
    string,
    { controller: AbortController; row: AnalysisWork }
  >();
  readonly skipped = new Set<string>();
  readonly log: AnalysisLog;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextLine = 0;
  private nextNotableLine = 0;
  private sequence = 0;
  private readonly publish: (log: AnalysisLog) => void;

  constructor(
    id: string,
    mode: AnalysisLog['mode'],
    total: number,
    sampleSize: number | undefined,
    publish: (log: AnalysisLog) => void,
    automatic = false
  ) {
    this.publish = publish;
    const started = Date.now();
    this.log = {
      id,
      mode,
      started,
      phase: 0,
      phases: [{ started, count: 0, total }],
      outcome: 'running',
      save: 'pending',
      collections: 0,
      links: 0,
      queries: 0,
      skipped: 0,
      slow: 0,
      hints: 0,
      active: [],
      problems: [],
      lines: [],
      notableLines: [],
      notableDropped: 0,
      recent: [],
    };
    this.line(
      `Started: ${total} collections, ${automatic ? `automatic sampling, up to ${sampleSize} documents each` : sampleSize === undefined ? 'all documents' : `${sampleSize} documents each`}`
    );
  }

  changed() {
    this.timer ??= setTimeout(() => this.flush(), 200);
  }

  flush() {
    this.stopUpdates();
    this.publish({
      ...this.log,
      active: Array.from(this.work.values(), ({ row }) => row),
      phases: this.log.phases.map((phase) => ({ ...phase })),
      problems: [...this.log.problems],
      lines: [
        ...this.log.lines.slice(this.nextLine),
        ...this.log.lines.slice(0, this.nextLine),
      ],
      notableLines: [
        ...this.log.notableLines.slice(this.nextNotableLine),
        ...this.log.notableLines.slice(0, this.nextNotableLine),
      ],
      recent: [...this.log.recent],
    });
  }

  stopUpdates() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  line(text: string, slow = false, problem = false, hint = false) {
    if (slow) this.log.slow++;
    if (hint) this.log.hints++;
    const line = {
      sequence: ++this.sequence,
      text,
      slow,
      problem,
      hint,
      time: Date.now(),
    };
    if (slow || problem || hint) {
      if (this.log.notableLines.length === NOTABLE_LIMIT)
        this.log.notableDropped++;
      this.log.notableLines[this.nextNotableLine] = line;
      this.nextNotableLine = (this.nextNotableLine + 1) % NOTABLE_LIMIT;
    }
    this.log.lines[this.nextLine] = line;
    this.nextLine = (this.nextLine + 1) % LOG_LIMIT;
    this.changed();
  }

  phase(index: number, total?: number) {
    this.log.phase = index;
    this.log.phases[index] = { started: Date.now(), count: 0, total };
    this.changed();
  }

  endPhase(index: number, detail?: string) {
    const phase = this.log.phases[index];
    phase.ended = Date.now();
    phase.detail = detail;
    this.changed();
  }

  problem(name: string, reason: AnalysisProblemReason) {
    if (
      this.log.problems.some(
        (problem) => problem.name === name && problem.reason === reason
      )
    )
      return;
    if (this.log.problems.length < NOTABLE_LIMIT)
      this.log.problems.push({ name, reason });
    this.line(
      `${name}: ${describeAnalysisProblem(reason)}`,
      reason === 'readTimeout' ||
        reason === 'allDocumentsTimeout' ||
        reason === 'linkDeadline',
      true
    );
  }

  startWork(ns: string, name: string, detail: string, waiting = false) {
    const controller = new AbortController();
    this.work.set(ns, {
      controller,
      row: {
        name,
        started: Date.now(),
        detail,
        waitingSince: waiting ? Date.now() : undefined,
      },
    });
    this.changed();
    return AbortSignal.any([this.controller.signal, controller.signal]);
  }

  updateWork(ns: string, detail: string, waiting = false) {
    const work = this.work.get(ns);
    if (!work) return;
    work.row = {
      ...work.row,
      detail,
      waitingSince: waiting ? Date.now() : undefined,
    };
    this.changed();
  }

  skip(name: string) {
    for (const [ns, { controller, row }] of this.work) {
      if (row.name !== name || controller.signal.aborted) continue;
      this.skipped.add(ns);
      this.log.skipped++;
      this.work.delete(ns);
      controller.abort();
      this.line(`${name}: Skipped`);
      return;
    }
  }

  endWork(ns: string) {
    this.work.delete(ns);
    this.changed();
  }

  finish(outcome: AnalysisLog['outcome'], failure?: string) {
    this.log.outcome = outcome;
    this.log.failure = failure;
    this.log.ended = Date.now();
    const phase = this.log.phases[this.log.phase];
    if (phase.ended === undefined) this.endPhase(this.log.phase);
    if (failure) this.line(failure, false, true);
    this.work.clear();
    this.flush();
  }
}

export function formatAnalysisTime(ms: number) {
  const seconds = Math.floor(Math.max(ms, 0) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function appendSaveResult(
  log: AnalysisLog,
  saved: boolean,
  time: number
): AnalysisLog {
  const line: AnalysisLogLine = {
    sequence: (log.lines.at(-1)?.sequence ?? 0) + 1,
    time,
    text: saved ? 'Diagram saved' : 'Diagram open. Save failed.',
    slow: false,
    problem: !saved,
  };
  return {
    ...log,
    save: saved ? 'saved' : 'failed',
    phases: log.phases.map((phase) => ({
      ...phase,
      ended: phase.ended ?? time,
    })),
    lines: [...log.lines.slice(1 - LOG_LIMIT), line],
    notableLines: saved
      ? log.notableLines
      : [...log.notableLines.slice(1 - NOTABLE_LIMIT), line],
    notableDropped:
      log.notableDropped +
      Number(!saved && log.notableLines.length === NOTABLE_LIMIT),
  };
}

export function describeNotableCutoff(log: AnalysisLog) {
  const count = log.notableDropped;
  return count === 1
    ? '1 older problem, slow entry or hint was omitted from the retained list.'
    : `${count} older problems, slow entries or hints were omitted from the retained list.`;
}

export function copyAnalysisLog(log: AnalysisLog) {
  const retained = new Map(
    [...log.lines, ...log.notableLines].map((line) => [line.sequence, line])
  );
  const output = Array.from(retained.values())
    .sort((a, b) => a.sequence - b.sequence)
    .map(
      ({ time, text }) => `${formatAnalysisTime(time - log.started)} ${text}`
    );
  if (log.notableDropped) output.push(describeNotableCutoff(log));
  output.push(`Queries sent: ${log.queries}`);
  return output.join('\n');
}
