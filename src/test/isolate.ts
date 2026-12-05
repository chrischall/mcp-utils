/**
 * Hermetic-home helpers for a vitest `setupFiles` entry.
 *
 * Consolidates the `tests/_setup.ts` copies (resy, simplisafe, schoolpass,
 * signupgenius, ofw, artsonia, canvas-parent, crowntowncompost, evite,
 * infinitecampus, harristeeter, honeybook, outlook, teams …): a temp dir, the
 * cache/state env pointed into it before every test, and an `afterAll`
 * tripwire that fails the suite if `~/.<name>-mcp` was touched.
 *
 * The tripwire follows resy-mcp's semantics, the most complete copy: it
 * samples the real state dir BEFORE the suite, so a cache `npm run smoke` left
 * there legitimately is not a failure, and a pre-existing dir the suite wrote
 * through is reported but NEVER deleted (it is the developer's real cache).
 * Deleting a dir the suite created is opt-in (`removeCreated`) — infinitecampus'
 * unconditional `rmSync` on a real home path is the hazard code-C flagged.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterAll, beforeEach } from 'vitest';

/** Options for {@link isolateStateDir}. */
export interface IsolateStateDirOptions {
  /** `mkdtemp` prefix (default `mcp-test-state-`). */
  prefix?: string;
  /** Env set before every test: a literal, or a function of the temp dir (`(dir) => join(dir, 'token.json')`). */
  env?: Record<string, string | ((dir: string) => string)>;
  /** Also point `HOME` / `USERPROFILE` at `<dir>/home` (default false). */
  home?: boolean;
}

/** The handle {@link isolateStateDir} returns. */
export interface IsolatedState {
  /** The temp dir (removed in `afterAll`). */
  dir: string;
  /** `os.homedir()` as it was before any redirect — what a leak guard must watch. */
  realHome: string;
}

/**
 * Create a temp dir now, apply `env` (and the optional `HOME` redirect)
 * before every test so a test that flips a value cannot leak it into the
 * next, and remove the dir and restore the touched env in `afterAll`.
 */
export function isolateStateDir(options: IsolateStateDirOptions = {}): IsolatedState {
  const realHome = homedir();
  const dir = mkdtempSync(join(tmpdir(), options.prefix ?? 'mcp-test-state-'));
  const keys = [...Object.keys(options.env ?? {}), ...(options.home ? ['HOME', 'USERPROFILE'] : [])];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  beforeEach(() => {
    for (const [key, value] of Object.entries(options.env ?? {})) {
      process.env[key] = typeof value === 'function' ? value(dir) : value;
    }
    if (options.home) {
      const home = join(dir, 'home');
      mkdirSync(home, { recursive: true });
      process.env.HOME = home;
      process.env.USERPROFILE = home;
    }
  });

  afterAll(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    // Only ever a dir this call created under the OS temp dir.
    if (relative(tmpdir(), dir).startsWith('..')) return;
    rmSync(dir, { recursive: true, force: true });
  });

  return { dir, realHome };
}

/** Options for {@link createHomeLeakGuard} / {@link installHomeLeakGuard}. */
export interface HomeLeakGuardOptions {
  /** State dirs relative to the home, e.g. `['.resy-mcp']`. */
  stateDirs: readonly string[];
  /** The home to watch (default `os.homedir()` at call time — call before any redirect). */
  home?: string;
  /** Delete a state dir the suite CREATED (never a pre-existing one). Default false. */
  removeCreated?: boolean;
}

/** A sampled state dir: relative path → mtime, or `null` when absent. */
type Snapshot = Map<string, number> | null;

function snapshot(dir: string, limit = 2000): Snapshot {
  if (!existsSync(dir)) return null;
  const out = new Map<string, number>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (out.size >= limit) return;
      const p = join(d, name);
      const st = lstatSync(p);
      out.set(relative(dir, p), st.mtimeMs);
      if (st.isDirectory()) walk(p);
    }
  };
  out.set('.', lstatSync(dir).mtimeMs);
  walk(dir);
  return out;
}

/**
 * Sample the state dirs now; `check()` re-samples and returns one line per
 * leak (`[]` when clean). The pure core of {@link installHomeLeakGuard}.
 */
export function createHomeLeakGuard(options: HomeLeakGuardOptions): { check: () => string[] } {
  const home = resolve(options.home ?? homedir());
  const dirs = options.stateDirs.map((d) => {
    const full = resolve(home, d);
    const rel = relative(home, full);
    if (d === '' || rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`createHomeLeakGuard: state dir ${JSON.stringify(d)} must be a path inside the home`);
    }
    return full;
  });
  const before = dirs.map((d) => snapshot(d));

  return {
    check: () => {
      const problems: string[] = [];
      dirs.forEach((dir, i) => {
        const prior = before[i]!;
        const now = snapshot(dir);
        if (now === null) return;
        if (prior === null) {
          if (options.removeCreated) {
            rmSync(dir, { recursive: true, force: true });
            problems.push(`A test created ${dir}. Removed it.`);
          } else problems.push(`A test created ${dir}. Left in place; delete it by hand.`);
          return;
        }
        const changed = [...now].filter(([p, m]) => p !== '.' && prior.get(p) !== m).map(([p]) => p);
        const removed = [...prior.keys()].filter((p) => !now.has(p));
        if (changed.length + removed.length > 0) {
          problems.push(
            `A test wrote to the existing ${dir} (changed: ${[...changed, ...removed].sort().join(', ')}). Left in place — it is a real cache.`,
          );
        }
      });
      return problems;
    },
  };
}

/**
 * Register the home tripwire: sample now, and fail the suite in `afterAll` if
 * any state dir was created or written. Assert the outcome, not the mechanism:
 * a client handed an injected env bypasses every `process.env` guard and falls
 * back to `os.homedir()`, which no variable can redirect.
 */
export function installHomeLeakGuard(options: HomeLeakGuardOptions): void {
  const guard = createHomeLeakGuard(options);
  afterAll(() => {
    const problems = guard.check();
    if (problems.length > 0) {
      throw new Error(
        `${problems.join('\n')}\nThe suite must never touch the real home directory — inject the cache-off / temp-file env into the client under test.`,
      );
    }
  });
}
