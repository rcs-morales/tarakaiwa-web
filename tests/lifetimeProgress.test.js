import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/lib/sync.js', () => ({
  fetchSessionHistory: vi.fn(async () => null),
}));
vi.mock('../src/lib/progressSync.js', () => ({
  fetchProgress: vi.fn(async () => null),
  mergeProgress: vi.fn(async () => true),
}));

import { history, recordSession, syncFromRemote, resetToLocal, resetProgress } from '../src/lib/history.svelte.js';
import { progress, activeLifetime, countRun, emptyLifetime, lifetimeFromEntries } from '../src/lib/progress.svelte.js';
import { computeBadges, computeLifetimeXP, lifetimeStreakDays, dayKey } from '../src/lib/gamification.svelte.js';
import { fetchSessionHistory } from '../src/lib/sync.js';
import { fetchProgress, mergeProgress } from '../src/lib/progressSync.js';
import { prefs } from '../src/lib/prefs.svelte.js';
import { KEYS } from '../src/lib/settings.js';

/** ISO timestamp at noon, n days before today (local). @param {number} n */
const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
};
/** @param {number} score @param {number} total @param {string} [at] */
const run = (score, total, at = new Date().toISOString()) => ({ at, score, total, jlpt: 'N5', deckId: null });
/** @param {any[]} entries @param {any} lifetime */
const earnedIds = (entries, lifetime) =>
  computeBadges(entries, prefs.dailyGoal, lifetime).badges.filter((b) => b.earned).map((b) => b.id);

describe('countRun (running totals and day streak)', () => {
  it('counts sessions, correct answers and perfect runs', () => {
    const l = emptyLifetime();
    countRun(l, run(10, 10));
    countRun(l, run(3, 10));
    expect(l).toMatchObject({ sessions: 2, correct: 13, perfect: 1 });
  });

  it('extends the streak on consecutive days, keeps it on the same day, and restarts after a gap', () => {
    const l = emptyLifetime();
    countRun(l, run(1, 1, daysAgo(5)));
    countRun(l, run(1, 1, daysAgo(4)));
    countRun(l, run(1, 1, daysAgo(4)));
    countRun(l, run(1, 1, daysAgo(3)));
    expect(l).toMatchObject({ streakRun: 3, bestStreak: 3, streakDay: dayKey(daysAgo(3)) });
    countRun(l, run(1, 1, daysAgo(1))); // skipped a day
    expect(l).toMatchObject({ streakRun: 1, bestStreak: 3, streakDay: dayKey(daysAgo(1)) });
  });

  it('leaves the streak alone for a run dated before the last practice day', () => {
    const l = emptyLifetime();
    countRun(l, run(1, 1, daysAgo(1)));
    countRun(l, run(1, 1, daysAgo(0)));
    countRun(l, run(1, 1, daysAgo(3)));
    expect(l).toMatchObject({ streakRun: 2, streakDay: dayKey(daysAgo(0)), sessions: 3 });
  });
});

describe('lifetimeFromEntries (one-time backfill)', () => {
  it('rebuilds totals, streaks and earned badges from history', () => {
    const entries = [run(4, 4, daysAgo(0)), run(2, 4, daysAgo(1)), run(4, 4, daysAgo(2)), run(1, 4, daysAgo(5))];
    const l = lifetimeFromEntries(entries, 3);
    expect(l).toMatchObject({ sessions: 4, correct: 11, perfect: 2, bestStreak: 3, streakRun: 3, streakDay: dayKey(daysAgo(0)) });
    expect(Object.keys(l.badges).sort()).toEqual(['first-session', 'perfect', 'streak-3']);
  });
});

describe('lifetime progress (signed out)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetToLocal();
    resetProgress();
    prefs.dailyGoal = 3;
    vi.mocked(mergeProgress).mockClear();
  });

  it('keeps XP and level growing after old runs leave the 100-run history', () => {
    for (let i = 0; i < 120; i++) recordSession({ score: 10, total: 10, jlpt: 'N5' });
    expect(history.entries).toHaveLength(100);
    const xp = computeLifetimeXP(history.entries, activeLifetime());
    expect(xp.totalXP).toBe(120 * 10 * 20); // not just the 100 runs history holds
    expect(activeLifetime()).toMatchObject({ sessions: 120, perfect: 120 });
  });

  it('keeps an earned badge after its runs have left the history', () => {
    for (let i = 0; i < 10; i++) recordSession({ score: 10, total: 10, jlpt: 'N5' });
    expect(earnedIds(history.entries, activeLifetime())).toContain('level-5');
    // The record survives even when the history it was earned from is gone.
    expect(earnedIds([], activeLifetime())).toEqual(
      expect.arrayContaining(['level-5', 'perfect-5', 'sessions-10', 'goal-day'])
    );
  });

  it('saves the record to this device and announces each badge only once', () => {
    recordSession({ score: 1, total: 2, jlpt: 'N5' });
    expect(progress.newBadges.map((b) => b.id)).toEqual(['first-session']);
    const stored = JSON.parse(localStorage.getItem(KEYS.LIFETIME_PROGRESS) || '{}');
    expect(stored.sessions).toBe(1);
    expect(Object.keys(stored.badges)).toEqual(['first-session']);

    recordSession({ score: 1, total: 2, jlpt: 'N5' });
    expect(progress.newBadges).toEqual([]);
    expect(mergeProgress).not.toHaveBeenCalled(); // signed out: nothing goes to the account
  });

  it('clears the record on Reset progress', () => {
    recordSession({ score: 2, total: 2, jlpt: 'N5' });
    resetProgress();
    expect(activeLifetime()).toEqual(emptyLifetime());
    expect(JSON.parse(localStorage.getItem(KEYS.LIFETIME_PROGRESS) || '{}').sessions).toBe(0);
  });
});

describe('lifetime progress (signed in)', () => {
  const remote = [run(5, 10, daysAgo(0)), run(5, 10, daysAgo(1))];

  beforeEach(() => {
    localStorage.clear();
    resetToLocal();
    resetProgress();
    prefs.dailyGoal = 3;
    vi.mocked(mergeProgress).mockClear();
    vi.mocked(fetchSessionHistory).mockResolvedValueOnce(remote);
  });

  it('shows the account record, fills in what history shows, and saves it', async () => {
    vi.mocked(fetchProgress).mockResolvedValueOnce({
      sessions: 150, correct: 800, perfect: 10, bestStreak: 0, streakDay: null, streakRun: 0, badges: {},
    });
    await syncFromRemote();

    expect(progress.signedIn).toBe(true);
    expect(activeLifetime()).toMatchObject({
      sessions: 150, correct: 800, bestStreak: 2, streakRun: 2, streakDay: dayKey(daysAgo(0)),
    });
    expect(computeLifetimeXP(history.entries, activeLifetime()).level).toBe(41); // 800 × 20 XP
    expect(earnedIds(history.entries, activeLifetime())).toEqual(
      expect.arrayContaining(['level-10', 'xp-1000', 'perfect-5', 'sessions-50'])
    );
    expect(mergeProgress).toHaveBeenCalledTimes(1);
    const merged = vi.mocked(mergeProgress).mock.calls[0][0];
    expect(merged).toMatchObject({ bestStreak: 2, streakRun: 2 });
    expect(Object.keys(merged.badges)).toEqual(expect.arrayContaining(['first-session', 'level-10', 'xp-1000']));
  });

  it('counts a new run into the account record and only announces badges new to the account', async () => {
    vi.mocked(fetchProgress).mockResolvedValueOnce({
      sessions: 49, correct: 100, perfect: 0, bestStreak: 2, streakDay: dayKey(daysAgo(0)), streakRun: 2,
      badges: { 'first-session': '2026-01-01T00:00:00Z' },
    });
    await syncFromRemote();
    vi.mocked(mergeProgress).mockClear();

    recordSession({ score: 10, total: 10, jlpt: 'N5' });
    expect(activeLifetime()).toMatchObject({ sessions: 50, correct: 110, perfect: 1 });
    expect(progress.newBadges.map((b) => b.id).sort()).toEqual(['perfect', 'sessions-50']);
    expect(Object.keys(vi.mocked(mergeProgress).mock.calls[0][0].badges)).toEqual(
      expect.arrayContaining(['first-session', 'perfect', 'sessions-50'])
    );
    // A badge already on the account keeps its first-earned time.
    expect(activeLifetime()?.badges['first-session']).toBe('2026-01-01T00:00:00Z');
  });

  it('keeps device and account records separate, like the histories', async () => {
    resetToLocal();
    recordSession({ score: 1, total: 1, jlpt: 'N5' }); // signed out, this device only
    vi.mocked(fetchProgress).mockResolvedValueOnce({ ...emptyLifetime(), sessions: 2, correct: 10 });
    await syncFromRemote();
    expect(activeLifetime()?.sessions).toBe(2);

    resetToLocal();
    expect(progress.signedIn).toBe(false);
    expect(activeLifetime()?.sessions).toBe(1);
  });

  it('falls back to the history window when the account record cannot be read', async () => {
    vi.mocked(fetchProgress).mockResolvedValueOnce(null);
    await syncFromRemote();
    expect(activeLifetime()).toBeNull();
    expect(computeLifetimeXP(history.entries, activeLifetime()).totalXP).toBe(10 * 20);

    recordSession({ score: 10, total: 10, jlpt: 'N5' });
    expect(progress.newBadges.map((b) => b.id).sort()).toEqual(['perfect']);
    expect(mergeProgress).not.toHaveBeenCalled();
  });
});

describe('lifetimeStreakDays', () => {
  it('shows the longer stored streak while it is still alive', () => {
    const l = { ...emptyLifetime(), streakDay: dayKey(daysAgo(1)), streakRun: 40 };
    expect(lifetimeStreakDays(5, l)).toBe(40);
  });

  it('ignores a stored streak that has lapsed', () => {
    const l = { ...emptyLifetime(), streakDay: dayKey(daysAgo(2)), streakRun: 40 };
    expect(lifetimeStreakDays(0, l)).toBe(0);
    expect(lifetimeStreakDays(3, null)).toBe(3);
  });
});
