import { describe, it, expect } from 'vitest';
import {
  computeXP, computeWeek, computeBadges, newlyEarnedBadges,
  computeLifetimeXP, latestStreak,
  XP_PER_CORRECT, BADGES,
} from '../src/lib/gamification.svelte.js';

/** ISO timestamp n days before now (local). */
function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString();
}

const run = (score, total, at = new Date().toISOString()) => ({ at, score, total, jlpt: 'N5' });

describe('computeWeek', () => {
  it('maps this week Monday-first with per-day XP and today flagged', () => {
    const now = new Date();
    const entries = [run(5, 10), run(3, 10)]; // both today
    const week = computeWeek(entries, now);

    expect(week.days).toHaveLength(7);
    expect(week.days.map((d) => d.label)).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);

    const today = week.days.find((d) => d.isToday);
    expect(today.practiced).toBe(true);
    expect(today.xp).toBe(8 * XP_PER_CORRECT);
    expect(week.weekXP).toBe(8 * XP_PER_CORRECT);

    // Monday-first ordering: days after today are future, none before are.
    const todayIdx = week.days.indexOf(today);
    expect(week.days.slice(todayIdx + 1).every((d) => d.isFuture)).toBe(true);
    expect(week.days.slice(0, todayIdx).every((d) => !d.isFuture)).toBe(true);
  });

  it('marks a zero-score session day as practiced with 0 XP', () => {
    const week = computeWeek([run(0, 10)]);
    const today = week.days.find((d) => d.isToday);
    expect(today.practiced).toBe(true);
    expect(today.xp).toBe(0);
  });
});

describe('computeBadges', () => {
  it('locks the whole catalog on an empty record', () => {
    const shelf = computeBadges([]);
    expect(shelf.total).toBe(BADGES.length);
    expect(shelf.earnedCount).toBe(0);
    expect(shelf.badges.every((b) => b.earned === false)).toBe(true);
  });

  it('earns first-session and perfect from one perfect run', () => {
    const shelf = computeBadges([run(10, 10)]);
    const earned = new Set(shelf.badges.filter((b) => b.earned).map((b) => b.id));
    expect(earned.has('first-session')).toBe(true);
    expect(earned.has('perfect')).toBe(true);
    expect(earned.has('streak-3')).toBe(false);
    expect(earned.has('sessions-10')).toBe(false);
  });

  it('earns streak badges from the best consecutive-day run anywhere in history', () => {
    // 7 consecutive days ending 3 days ago — a broken current streak still counts.
    const entries = [3, 4, 5, 6, 7, 8, 9].map((n) => run(2, 10, daysAgo(n)));
    const earned = new Set(computeBadges(entries).badges.filter((b) => b.earned).map((b) => b.id));
    expect(earned.has('streak-3')).toBe(true);
    expect(earned.has('streak-7')).toBe(true);
    expect(earned.has('streak-30')).toBe(false);
  });

  it('earns goal-day when any day has 3+ sessions', () => {
    const entries = [run(1, 10), run(1, 10), run(1, 10)]; // all today
    const earned = new Set(computeBadges(entries).badges.filter((b) => b.earned).map((b) => b.id));
    expect(earned.has('goal-day')).toBe(true);
  });

  it('uses the given daily goal for goal-day', () => {
    const earnedWith = (entries, goal) =>
      computeBadges(entries, goal).badges.find((b) => b.id === 'goal-day').earned;
    const twoToday = [run(1, 10), run(1, 10)];
    const threeToday = [...twoToday, run(1, 10)];
    expect(earnedWith(twoToday, 2)).toBe(true);
    expect(earnedWith(twoToday, 3)).toBe(false);
    expect(earnedWith(threeToday, 5)).toBe(false);
    expect(earnedWith([run(1, 10)], 1)).toBe(true);
  });

  it('earns level and XP badges from lifetime correct answers', () => {
    // 100 correct = 2000 XP = level 6.
    const entries = Array.from({ length: 10 }, () => run(10, 10));
    expect(computeXP(entries).totalXP).toBe(2000);
    const earned = new Set(computeBadges(entries).badges.filter((b) => b.earned).map((b) => b.id));
    expect(earned.has('level-5')).toBe(true);
    expect(earned.has('xp-1000')).toBe(true);
    expect(earned.has('level-10')).toBe(false);
  });
});

describe('newlyEarnedBadges', () => {
  it('returns only badges the newest entry flipped', () => {
    // 9 prior imperfect sessions; the newest (10th) is perfect.
    const prior = Array.from({ length: 9 }, (_, i) => run(5, 10, daysAgo(i + 1)));
    const entries = [run(10, 10), ...prior];

    const fresh = newlyEarnedBadges(entries).map((b) => b.id);
    expect(fresh).toContain('perfect');     // first perfect run
    expect(fresh).toContain('sessions-10'); // 10th session
    expect(fresh).not.toContain('first-session'); // earned long before
  });

  it('is empty when the newest entry unlocks nothing new', () => {
    // first-session was already earned by the older entry alone, and a 2-day
    // streak / 2 sessions crosses no other threshold.
    const entries = [run(5, 10), run(6, 10, daysAgo(1))];
    expect(newlyEarnedBadges(entries)).toEqual([]);
  });

  it('is empty on an empty record', () => {
    expect(newlyEarnedBadges([])).toEqual([]);
  });

  it('flips goal-day on the run that reaches the given daily goal', () => {
    const today = [run(1, 10), run(1, 10), run(1, 10)];
    expect(newlyEarnedBadges(today.slice(1), 2).map((b) => b.id)).toContain('goal-day');
    expect(newlyEarnedBadges(today, 2).map((b) => b.id)).not.toContain('goal-day'); // already met
    expect(newlyEarnedBadges(today, 4).map((b) => b.id)).not.toContain('goal-day'); // not yet met
  });
});

describe('lifetime record', () => {
  const lifetime = (over = {}) => ({
    sessions: 0, correct: 0, perfect: 0, bestStreak: 0, streakDay: null, streakRun: 0, badges: {}, ...over,
  });

  it('keeps a stored badge earned even when the history no longer passes its rule', () => {
    const shelf = computeBadges([], 3, lifetime({ badges: { 'streak-30': '2026-01-01T00:00:00Z' } }));
    expect(shelf.badges.find((b) => b.id === 'streak-30').earned).toBe(true);
    expect(shelf.earnedCount).toBe(1);
  });

  it('tests the rules against the larger of the history and the running totals', () => {
    const ids = (l) => computeBadges([run(1, 2)], 3, l).badges.filter((b) => b.earned).map((b) => b.id);
    expect(ids(lifetime({ sessions: 50, correct: 400, perfect: 5, bestStreak: 30 }))).toEqual(
      expect.arrayContaining(['sessions-50', 'level-10', 'xp-1000', 'perfect-5', 'streak-30'])
    );
    expect(ids(null)).toEqual(['first-session']);
  });

  it('computes lifetime XP from the running total when it is larger', () => {
    expect(computeLifetimeXP([run(5, 10)], lifetime({ correct: 100 })).totalXP).toBe(100 * XP_PER_CORRECT);
    expect(computeLifetimeXP([run(5, 10)], lifetime({ correct: 1 })).totalXP).toBe(5 * XP_PER_CORRECT);
    expect(computeLifetimeXP([run(5, 10)], null)).toEqual(computeXP([run(5, 10)]));
  });

  it('finds the streak ending at the newest practice day', () => {
    expect(latestStreak([run(1, 1, daysAgo(0)), run(1, 1, daysAgo(1)), run(1, 1, daysAgo(1)), run(1, 1, daysAgo(3))]).run).toBe(2);
    expect(latestStreak([])).toEqual({ day: null, run: 0 });
  });
});
