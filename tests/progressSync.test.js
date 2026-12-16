import { describe, it, expect, vi, beforeEach } from 'vitest';

const { calls, results, client } = vi.hoisted(() => {
  /** @type {{ table: string, op: string, arg?: any, eq?: any[] }[]} */
  const calls = [];
  /** @type {Record<string, any[]>} queued { data, error } per "table.op" */
  const results = {};
  const next = (key) => (results[key]?.length ? results[key].shift() : { data: null, error: null });
  const builder = (table) => {
    const q = {
      op: '',
      arg: undefined,
      eqs: /** @type {any[]} */ ([]),
      select(cols) { if (!q.op) q.op = 'select'; q.arg = q.arg ?? cols; return q; },
      insert(row) { q.op = 'insert'; q.arg = row; return q; },
      delete() { q.op = 'delete'; return q; },
      eq(col, val) { q.eqs.push([col, val]); return q; },
      maybeSingle() { return q; },
      then(resolve, reject) {
        calls.push({ table, op: q.op, arg: q.arg, eq: q.eqs });
        return Promise.resolve(next(`${table}.${q.op}`)).then(resolve, reject);
      },
    };
    return q;
  };
  const client = {
    from: vi.fn((table) => builder(table)),
    rpc: vi.fn(async (fn, args) => { calls.push({ table: fn, op: 'rpc', arg: args }); return next(`${fn}.rpc`); }),
  };
  return { calls, results, client };
});

vi.mock('../src/lib/supabase.js', () => ({ supabaseClient: client }));
vi.mock('../src/lib/auth.js', () => ({
  getCurrentUser: vi.fn(() => ({ id: 'user-1' })),
  isLoggedIn: vi.fn(() => true),
}));

import { fetchProgress, mergeProgress } from '../src/lib/progressSync.js';
import { saveSessionResult, deleteAllSessionResults } from '../src/lib/sync.js';
import { getCurrentUser } from '../src/lib/auth.js';
import { dayKey } from '../src/lib/gamification.svelte.js';

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(results)) delete results[k];
  vi.mocked(getCurrentUser).mockReturnValue(/** @type {any} */ ({ id: 'user-1' }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('fetchProgress', () => {
  it('maps the user_progress row to a Lifetime record', async () => {
    results['user_progress.select'] = [{ data: {
      sessions: 150, correct: 800, perfect: 10, best_streak: 7, streak_day: '2026-12-15', streak_run: 3,
      badges: { perfect: '2026-12-01T00:00:00Z' },
    }, error: null }];
    expect(await fetchProgress()).toEqual({
      sessions: 150, correct: 800, perfect: 10, bestStreak: 7, streakDay: '2026-12-15', streakRun: 3,
      badges: { perfect: '2026-12-01T00:00:00Z' },
    });
    expect(calls[0].eq).toEqual([['user_id', 'user-1']]);
  });

  it('returns an empty record for an account with no row yet', async () => {
    expect(await fetchProgress()).toMatchObject({ sessions: 0, correct: 0, badges: {} });
  });

  it('returns null on error (e.g. migration not applied) and when signed out', async () => {
    results['user_progress.select'] = [{ data: null, error: { code: '42P01', message: 'missing' } }];
    expect(await fetchProgress()).toBeNull();
    vi.mocked(getCurrentUser).mockReturnValue(null);
    expect(await fetchProgress()).toBeNull();
  });
});

describe('mergeProgress', () => {
  it('calls merge_user_progress with the badges and streak facts', async () => {
    const ok = await mergeProgress({ bestStreak: 4, streakDay: '2026-12-16', streakRun: 2, badges: { perfect: 'x' } });
    expect(ok).toBe(true);
    expect(client.rpc).toHaveBeenCalledWith('merge_user_progress', {
      p_best_streak: 4, p_streak_day: '2026-12-16', p_streak_run: 2, p_badges: { perfect: 'x' },
    });
  });

  it('reports failure without throwing', async () => {
    results['merge_user_progress.rpc'] = [{ data: null, error: { message: 'nope' } }];
    expect(await mergeProgress({ bestStreak: 0, streakDay: null, streakRun: 0, badges: {} })).toBe(false);
  });
});

describe('saveSessionResult', () => {
  const payload = { jlpt_level: 'N5', score: 3, total: 4, results: [], deckId: null };

  it("sends the player's local day with the run", async () => {
    await saveSessionResult(payload);
    expect(calls).toHaveLength(1);
    expect(calls[0].arg).toMatchObject({ user_id: 'user-1', score: 3, total: 4, local_day: dayKey(new Date()) });
  });

  it('saves the run without local_day when the column does not exist yet', async () => {
    results['session_results.insert'] = [{ data: null, error: { code: 'PGRST204', message: "Could not find the 'local_day' column" } }];
    await saveSessionResult(payload);
    expect(calls).toHaveLength(2);
    expect(calls[1].arg).not.toHaveProperty('local_day');
    expect(calls[1].arg).toMatchObject({ score: 3, total: 4 });
  });
});

describe('deleteAllSessionResults', () => {
  it('also deletes the account lifetime record', async () => {
    expect(await deleteAllSessionResults()).toBe(true);
    expect(calls.map((c) => `${c.table}.${c.op}`)).toEqual(['session_results.delete', 'user_progress.delete']);
    expect(calls[1].eq).toEqual([['user_id', 'user-1']]);
  });

  it('treats a missing user_progress table as nothing to delete', async () => {
    results['user_progress.delete'] = [{ data: null, error: { code: 'PGRST205', message: 'not found' } }];
    expect(await deleteAllSessionResults()).toBe(true);
  });

  it('reports a failed lifetime delete', async () => {
    results['user_progress.delete'] = [{ data: null, error: { code: '500', message: 'boom' } }];
    expect(await deleteAllSessionResults()).toBe(false);
  });
});
