// ─────────────────────────────────────────────
// LIFETIME PROGRESS — running totals + kept badges
// ─────────────────────────────────────────────
//
// The session history only keeps the last 100 runs, so XP, level, session
// counts, streaks and badges derived from it alone could go down as old runs
// dropped off. This module keeps a running Lifetime record next to it:
//
//   local    — this device's record (localStorage KEYS.LIFETIME_PROGRESS),
//              counting every run played here, like the local history.
//   account  — the signed-in account's record (user_progress table, see
//              progressSync.js), counting every run saved to the account.
//
// They stay separate, the same way the local and cloud histories do: the
// screens show the account record while signed in and the device record
// while signed out, and signing in doesn't copy one into the other.
//
// A badge goes into the record the first time its rule passes and never
// leaves it (until Reset progress). "New badge" on Results means "not in the
// record before this run", so a badge is only ever announced once.

import { get, set, KEYS } from './settings.js';
import { BADGES, computeBadges, dayKey, isNextDay, bestStreakDays, latestStreak, DAILY_GOAL_DEFAULT } from './gamification.svelte.js';
import { fetchProgress, mergeProgress } from './progressSync.js';

/** @typedef {import('./gamification.svelte.js').Lifetime} Lifetime */
/** @typedef {import('./gamification.svelte.js').Run} Run */
/** @typedef {import('./gamification.svelte.js').Badge} Badge */

/** @returns {Lifetime} */
export function emptyLifetime() {
  return { sessions: 0, correct: 0, perfect: 0, bestStreak: 0, streakDay: null, streakRun: 0, badges: {} };
}

/**
 * A Lifetime record rebuilt from a history array — the one-time backfill for
 * a device or account that has history but no record yet.
 * @param {Run[]} entries  newest first
 * @param {number} dailyGoal
 * @returns {Lifetime}
 */
export function lifetimeFromEntries(entries, dailyGoal) {
  const latest = latestStreak(entries);
  /** @type {Lifetime} */
  const l = {
    sessions: entries.length,
    correct: entries.reduce((sum, e) => sum + (e.score || 0), 0),
    perfect: entries.filter((e) => e.total > 0 && e.score === e.total).length,
    bestStreak: bestStreakDays(entries),
    streakDay: latest.day,
    streakRun: latest.run,
    badges: {},
  };
  keepEarnedBadges(l, entries, dailyGoal);
  return l;
}

/**
 * Count one finished run into a record (mutates it). The streak logic is the
 * same as the database trigger's, so the account record shown before the
 * next fetch matches what the server stores.
 * @param {Lifetime} l
 * @param {Run} run
 */
export function countRun(l, run) {
  l.sessions += 1;
  l.correct += run.score || 0;
  if (run.total > 0 && run.score === run.total) l.perfect += 1;

  const day = dayKey(run.at);
  if (!l.streakDay || (day > l.streakDay && !isNextDay(l.streakDay, day))) {
    l.streakRun = 1;
  } else if (isNextDay(l.streakDay, day)) {
    l.streakRun += 1;
  } // same day, or an earlier day after a clock / time-zone change: keep the run
  if (!l.streakDay || day > l.streakDay) l.streakDay = day;
  l.bestStreak = Math.max(l.bestStreak, l.streakRun);
}

/**
 * Add every badge whose rule now passes to the record (mutates it).
 * @param {Lifetime} l
 * @param {Run[]} entries  the history window shown alongside this record
 * @param {number} dailyGoal
 * @returns {string[]}  ids that weren't in the record before
 */
export function keepEarnedBadges(l, entries, dailyGoal) {
  const now = new Date().toISOString();
  const added = [];
  for (const b of computeBadges(entries, dailyGoal, l).badges) {
    if (b.earned && !l.badges[b.id]) {
      l.badges[b.id] = now;
      added.push(b.id);
    }
  }
  return added;
}

// ─────────────────────────────────────────────
// Device record
// ─────────────────────────────────────────────

/** @returns {Run[]} the device-local history (same key history.svelte.js uses) */
function readLocalHistory() {
  try {
    const arr = JSON.parse(get(KEYS.SESSION_HISTORY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function storedDailyGoal() {
  const n = Number(get(KEYS.DAILY_GOAL));
  return Number.isFinite(n) && n > 0 ? n : DAILY_GOAL_DEFAULT;
}

/** @param {unknown} raw @returns {Lifetime | null} */
function parseLifetime(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const o = /** @type {Record<string, any>} */ (raw);
  const num = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    sessions: num(o.sessions),
    correct: num(o.correct),
    perfect: num(o.perfect),
    bestStreak: num(o.bestStreak),
    streakDay: typeof o.streakDay === 'string' ? o.streakDay : null,
    streakRun: num(o.streakRun),
    badges: o.badges && typeof o.badges === 'object' ? { ...o.badges } : {},
  };
}

/** Load the device record, backfilling it once from local history. @returns {Lifetime} */
function loadLocal() {
  let stored = null;
  try {
    const raw = get(KEYS.LIFETIME_PROGRESS);
    stored = raw ? parseLifetime(JSON.parse(raw)) : null;
  } catch {
    stored = null;
  }
  if (stored) return stored;
  const backfilled = lifetimeFromEntries(readLocalHistory(), storedDailyGoal());
  saveLocal(backfilled);
  return backfilled;
}

/** @param {Lifetime} l */
function saveLocal(l) {
  set(KEYS.LIFETIME_PROGRESS, JSON.stringify(l));
}

// ─────────────────────────────────────────────
// Reactive state
// ─────────────────────────────────────────────

export const progress = $state({
  local: loadLocal(),
  /** The account record; null when signed out or when it couldn't be read. @type {Lifetime | null} */
  account: null,
  /** Whether the history view is showing the account's history. */
  signedIn: false,
  /** Badges the last recorded run unlocked (Results' "new badge" banners). @type {Badge[]} */
  newBadges: [],
});

/**
 * The record that goes with the history view on screen. Null while signed in
 * without a readable account record: callers then use the history alone.
 * @returns {Lifetime | null}
 */
export function activeLifetime() {
  return progress.signedIn ? progress.account : progress.local;
}

/** @param {string[]} ids @returns {Badge[]} */
function badgesById(ids) {
  return BADGES.filter((b) => ids.includes(b.id));
}

/**
 * Count a finished run into the records and work out which badges it
 * unlocked. Called by history.recordSession after it prepends the run.
 * @param {Run} run
 * @param {{ localEntries: Run[], viewEntries: Run[], dailyGoal: number }} ctx
 *   localEntries: this device's history; viewEntries: the history on screen
 *   (the account's while signed in). Both already include the run.
 */
export function recordProgress(run, { localEntries, viewEntries, dailyGoal }) {
  const local = progress.local;
  countRun(local, run);
  const newLocal = keepEarnedBadges(local, localEntries, dailyGoal);
  saveLocal(local);

  if (!progress.signedIn) {
    progress.newBadges = badgesById(newLocal);
    return;
  }

  const account = progress.account;
  if (!account) {
    // No account record to compare against: the history window decides, as
    // it did before lifetime records existed.
    const before = new Set(computeBadges(viewEntries.slice(1), dailyGoal).badges.filter((b) => b.earned).map((b) => b.id));
    progress.newBadges = computeBadges(viewEntries, dailyGoal).badges.filter((b) => b.earned && !before.has(b.id));
    return;
  }

  // The database trigger counts the run on the server; mirror it here so the
  // screens update now, then store any new badges.
  countRun(account, run);
  const newAccount = keepEarnedBadges(account, viewEntries, dailyGoal);
  progress.newBadges = badgesById(newAccount);
  if (newAccount.length) pushAccount(account);
}

/** @param {Lifetime} l */
function pushAccount(l) {
  mergeProgress({ bestStreak: l.bestStreak, streakDay: l.streakDay, streakRun: l.streakRun, badges: $state.snapshot(l.badges) });
}

/**
 * Switch to the signed-in account's record. Called by history.syncFromRemote
 * once it has the account's history. Fills in what the record can learn from
 * that history (best streak, current streak, earned badges) and saves it.
 * @param {Run[]} accountEntries
 * @param {number} dailyGoal
 */
export async function loadAccountProgress(accountEntries, dailyGoal) {
  progress.signedIn = true;
  const fetched = await fetchProgress();
  if (!fetched) {
    progress.account = null;
    return;
  }

  let changed = false;
  const windowBest = bestStreakDays(accountEntries);
  if (windowBest > fetched.bestStreak) {
    fetched.bestStreak = windowBest;
    changed = true;
  }
  const latest = latestStreak(accountEntries);
  if (latest.day && (!fetched.streakDay || latest.day > fetched.streakDay
      || (latest.day === fetched.streakDay && latest.run > fetched.streakRun))) {
    fetched.streakDay = latest.day;
    fetched.streakRun = latest.run;
    changed = true;
  }
  if (keepEarnedBadges(fetched, accountEntries, dailyGoal).length) changed = true;

  progress.account = fetched;
  if (changed) pushAccount(fetched);
}

/** Back to the device record (call on sign-out). */
export function useLocalProgress() {
  progress.signedIn = false;
  progress.account = null;
  progress.newBadges = [];
}

/** Clear the records (Reset progress). The account row is deleted by sync.js. */
export function resetLifetime() {
  progress.local = emptyLifetime();
  saveLocal(progress.local);
  if (progress.account) progress.account = emptyLifetime();
  progress.newBadges = [];
}
