// ─────────────────────────────────────────────
// GAMIFICATION — derived XP / level / daily-goal (Phase 5d)
// ─────────────────────────────────────────────
//
// Each correct answer is worth XP_PER_CORRECT and levels are fixed
// XP_PER_LEVEL bands. The history view only keeps the last 100 runs, so the
// lifetime figures (total XP, level, session count, best streak, earned
// badges) come from a running Lifetime record kept by progress.svelte.js;
// the helpers here take that record and the recent history, and use
// whichever shows more, so nothing goes down as old runs drop off.

/** @typedef {Pick<import('./history.svelte.js').HistoryEntry, 'at' | 'score' | 'total'>} Run  A recorded practice run. */

/**
 * @typedef {object} Lifetime  Running totals that outlive the history window.
 * @property {number} sessions     recorded runs, ever
 * @property {number} correct      correct answers, ever (XP = correct × XP_PER_CORRECT)
 * @property {number} perfect      perfect-score runs, ever
 * @property {number} bestStreak   longest run of consecutive practice days
 * @property {string | null} streakDay  yyyy-mm-dd of the last practice day
 * @property {number} streakRun    consecutive days ending at streakDay
 * @property {Record<string, string>} badges  earned badge id → ISO time first earned
 */

export const XP_PER_CORRECT = 20;
export const XP_PER_LEVEL = 400;
export const DAILY_GOAL_DEFAULT = 3;

// Level titles by level number (1-indexed); levels past the list reuse the last.
const LEVEL_TITLES = [
  '入門',     // Lv 1 — Beginner
  '初心者',   // Lv 2 — Novice
  '練習生',   // Lv 3 — Trainee
  '見習い',   // Lv 4 — Apprentice
  '話し手',   // Lv 5 — Speaker
  '達人',     // Lv 6 — Expert
  '師範',     // Lv 7+ — Master
];

/** @param {number} level */
export function levelTitle(level) {
  return LEVEL_TITLES[Math.min(level, LEVEL_TITLES.length) - 1] ?? LEVEL_TITLES[0];
}

/**
 * Derive XP / level facts from a history array (entries: [{ score, total, ... }]).
 * - totalXP:     lifetime XP (correct answers × XP_PER_CORRECT)
 * - level:       1-indexed level from fixed XP_PER_LEVEL bands
 * - xpInLevel:   XP earned within the current level (0..xpForLevel)
 * - xpForLevel:  XP span of a level
 * - xpToNext:    XP remaining until the next level
 * - title:       Japanese rank title for the level
 * @param {Run[]} entries
 */
export function computeXP(entries) {
  return xpFromCorrect(entries.reduce((sum, e) => sum + (e.score || 0), 0));
}

/**
 * Lifetime XP / level: the stored running total, or the recent history's sum
 * when that is larger (no record yet, or runs the record hasn't counted).
 * @param {Run[]} entries
 * @param {Lifetime | null | undefined} lifetime
 */
export function computeLifetimeXP(entries, lifetime) {
  const windowCorrect = entries.reduce((sum, e) => sum + (e.score || 0), 0);
  return xpFromCorrect(Math.max(windowCorrect, lifetime?.correct || 0));
}

/** @param {number} totalCorrect */
export function xpFromCorrect(totalCorrect) {
  const totalXP = totalCorrect * XP_PER_CORRECT;
  const level = Math.floor(totalXP / XP_PER_LEVEL) + 1;
  const xpInLevel = totalXP % XP_PER_LEVEL;
  const xpForLevel = XP_PER_LEVEL;
  const xpToNext = xpForLevel - xpInLevel;
  return { totalXP, level, xpInLevel, xpForLevel, xpToNext, title: levelTitle(level) };
}

/** yyyy-mm-dd in local time — same day definition history.js uses for streaks.
 * @param {string | number | Date} date */
export function dayKey(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * How many sessions were completed today vs. the daily goal target.
 * - done:   today's entries, capped at target
 * - target: sessions/day goal (default DAILY_GOAL_DEFAULT)
 * - met:    whether the goal is reached
 * @param {Run[]} entries
 * @param {number} [target]
 */
export function computeDailyGoal(entries, target = DAILY_GOAL_DEFAULT) {
  const today = dayKey(new Date());
  const done = entries.reduce((n, e) => n + (dayKey(e.at) === today ? 1 : 0), 0);
  return { done: Math.min(done, target), rawDone: done, target, met: done >= target };
}

// ─────────────────────────────────────────────
// WEEKLY VIEW — streak circles + XP chart (Progress screen)
// ─────────────────────────────────────────────

/**
 * The current Monday-first week as 7 day objects for the Progress screen:
 * [{ label, key, xp, practiced, isToday, isFuture }], plus weekXP (total XP
 * earned this week). XP per day = correct answers that day × XP_PER_CORRECT.
 * @param {Run[]} entries
 * @param {Date} [now]
 */
export function computeWeek(entries, now = new Date()) {
  const xpByDay = new Map();
  const playedDays = new Set();
  for (const e of entries) {
    const k = dayKey(e.at);
    playedDays.add(k);
    xpByDay.set(k, (xpByDay.get(k) || 0) + (e.score || 0) * XP_PER_CORRECT);
  }

  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7)); // back to Monday
  const todayKey = dayKey(now);
  const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

  let weekXP = 0;
  const days = labels.map((label, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const key = dayKey(d);
    const xp = xpByDay.get(key) || 0;
    weekXP += xp;
    return {
      label,
      key,
      xp,
      practiced: playedDays.has(key),
      isToday: key === todayKey,
      isFuture: key > todayKey, // zero-padded yyyy-mm-dd compares lexicographically
    };
  });
  return { days, weekXP };
}

// ─────────────────────────────────────────────
// BADGES — achievement catalog derived from history
// ─────────────────────────────────────────────
//
// The rules test facts from the recent history (capped at 100 entries) and
// from the Lifetime record, whichever is larger. A badge stays earned once it
// is in the record's badges, even if its rule no longer passes on what the
// history window shows.

/** Whether day key b is the calendar day after day key a.
 * @param {string} a @param {string} b */
export function isNextDay(a, b) {
  return Date.parse(b) - Date.parse(a) === 86_400_000; // UTC midnights
}

/** Longest run of consecutive practice days anywhere in the record.
 * @param {Run[]} entries */
export function bestStreakDays(entries) {
  const days = [...new Set(entries.map((e) => dayKey(e.at)))].sort();
  let best = 0;
  let run = 0;
  /** @type {number | null} */
  let prevMs = null;
  for (const k of days) {
    const ms = Date.parse(k); // UTC midnight — uniform for day arithmetic
    run = prevMs !== null && ms - prevMs === 86_400_000 ? run + 1 : 1;
    if (run > best) best = run;
    prevMs = ms;
  }
  return best;
}

/**
 * Consecutive practice days ending at the newest entry's day.
 * @param {Run[]} entries  newest first
 * @returns {{ day: string | null, run: number }}
 */
export function latestStreak(entries) {
  const days = [...new Set(entries.map((e) => dayKey(e.at)))].sort().reverse();
  if (!days.length) return { day: null, run: 0 };
  let run = 1;
  while (run < days.length && isNextDay(days[run], days[run - 1])) run++;
  return { day: days[0], run };
}

/**
 * The current day streak to show: the recent history's count, or the
 * Lifetime record's run when it is longer and still alive (last practiced
 * today or yesterday — the same grace computeStats gives).
 * @param {number} windowStreak  computeStats(entries).streakDays
 * @param {Lifetime | null | undefined} lifetime
 * @param {Date} [now]
 */
export function lifetimeStreakDays(windowStreak, lifetime, now = new Date()) {
  if (!lifetime?.streakDay) return windowStreak;
  const today = dayKey(now);
  const alive = lifetime.streakDay === today || isNextDay(lifetime.streakDay, today);
  return alive ? Math.max(windowStreak, lifetime.streakRun) : windowStreak;
}

/**
 * @typedef {object} BadgeFacts  What the badge tests look at.
 * @property {number} sessions
 * @property {number} totalXP
 * @property {number} level
 * @property {number} perfectSessions
 * @property {number} goalDays  days the daily goal was met
 * @property {number} bestStreak
 */

/**
 * @typedef {object} Badge
 * @property {string} id
 * @property {string} emoji
 * @property {string} caption  Japanese caption
 * @property {string} label
 * @property {'amber' | 'green' | 'primary'} tint
 * @property {(facts: BadgeFacts) => boolean} test
 */

/**
 * @param {Run[]} entries
 * @param {number} dailyGoal  sessions/day that count as meeting the goal
 * @param {Lifetime | null | undefined} lifetime
 * @returns {BadgeFacts}
 */
function badgeFacts(entries, dailyGoal, lifetime) {
  const { totalXP, level } = computeLifetimeXP(entries, lifetime);
  const perDay = new Map();
  let perfectSessions = 0;
  for (const e of entries) {
    const k = dayKey(e.at);
    perDay.set(k, (perDay.get(k) || 0) + 1);
    if (e.total > 0 && e.score === e.total) perfectSessions++;
  }
  const goalDays = [...perDay.values()].filter((n) => n >= dailyGoal).length;
  return {
    sessions: Math.max(entries.length, lifetime?.sessions || 0),
    totalXP,
    level,
    perfectSessions: Math.max(perfectSessions, lifetime?.perfect || 0),
    goalDays,
    bestStreak: Math.max(bestStreakDays(entries), lifetime?.bestStreak || 0),
  };
}

/** tint: which card palette the earned tile uses — 'amber' | 'green' | 'primary'.
 * @type {Badge[]} */
export const BADGES = [
  { id: 'first-session', emoji: '🌱', caption: 'はじめの一歩', label: 'First session',   tint: 'green',   test: (f) => f.sessions >= 1 },
  { id: 'streak-3',      emoji: '🔥', caption: '3日連続',      label: '3-day streak',    tint: 'amber',   test: (f) => f.bestStreak >= 3 },
  { id: 'streak-7',      emoji: '🏅', caption: '7日連続',      label: '7-day streak keeper', tint: 'amber', test: (f) => f.bestStreak >= 7 },
  { id: 'streak-30',     emoji: '👑', caption: '30日連続',     label: '30-day streak',   tint: 'amber',   test: (f) => f.bestStreak >= 30 },
  { id: 'perfect',       emoji: '🎯', caption: '満点',         label: 'Perfect score',   tint: 'green',   test: (f) => f.perfectSessions >= 1 },
  { id: 'perfect-5',     emoji: '💎', caption: '満点×5',       label: '5 perfect scores', tint: 'primary', test: (f) => f.perfectSessions >= 5 },
  { id: 'goal-day',      emoji: '⚡', caption: '目標達成',     label: 'Daily goal met',  tint: 'primary', test: (f) => f.goalDays >= 1 },
  { id: 'sessions-10',   emoji: '📚', caption: '十回練習',     label: '10 sessions',     tint: 'green',   test: (f) => f.sessions >= 10 },
  { id: 'sessions-50',   emoji: '🎓', caption: '五十回',       label: '50 sessions',     tint: 'green',   test: (f) => f.sessions >= 50 },
  { id: 'level-5',       emoji: '⭐', caption: '話し手',       label: 'Reach Lv 5',      tint: 'primary', test: (f) => f.level >= 5 },
  { id: 'level-10',      emoji: '🚀', caption: 'Lv 10',        label: 'Reach Lv 10',     tint: 'amber',   test: (f) => f.level >= 10 },
  { id: 'xp-1000',       emoji: '✨', caption: '千XP',         label: 'Earn 1,000 XP',   tint: 'primary', test: (f) => f.totalXP >= 1000 },
];

/**
 * Evaluate the catalog against a history array and the Lifetime record.
 * Returns { badges: [{ ...def, earned }], earnedCount, total }.
 * dailyGoal is the user's Daily goal (prefs.dailyGoal), the same target the
 * Dashboard and Results use, so 目標達成 agrees with what they show.
 * A badge already in lifetime.badges stays earned whatever the rules say now.
 * @param {Run[]} entries
 * @param {number} [dailyGoal]
 * @param {Lifetime | null} [lifetime]
 */
export function computeBadges(entries, dailyGoal = DAILY_GOAL_DEFAULT, lifetime = null) {
  const facts = badgeFacts(entries, dailyGoal, lifetime);
  const kept = lifetime?.badges || {};
  const badges = BADGES.map((b) => ({ ...b, earned: Boolean(kept[b.id]) || b.test(facts) }));
  return { badges, earnedCount: badges.filter((b) => b.earned).length, total: BADGES.length };
}

/**
 * Badges that flipped to earned because of the newest entry — i.e. earned on
 * the full history but not without entries[0]. Results calls this right after
 * recordSession prepends the finished run, to show the "new badge" banner.
 * Only meaningful when entries[0] really is the run just finished: callers
 * must not use it after a session that recorded nothing.
 * @param {Run[]} entries
 * @param {number} [dailyGoal]
 */
export function newlyEarnedBadges(entries, dailyGoal = DAILY_GOAL_DEFAULT) {
  if (!entries.length) return [];
  const before = new Set(
    computeBadges(entries.slice(1), dailyGoal).badges.filter((b) => b.earned).map((b) => b.id)
  );
  return computeBadges(entries, dailyGoal).badges.filter((b) => b.earned && !before.has(b.id));
}
