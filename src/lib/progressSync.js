// ─────────────────────────────────────────────
// LIFETIME PROGRESS SYNC — user_progress table (signed-in only)
// ─────────────────────────────────────────────
//
// The account's running totals live in user_progress (migration 0005). The
// database bumps sessions / correct / perfect / streak itself, from a trigger
// on session_results inserts, so this module never writes counters: it reads
// the row, and merges earned badges and window-derived streak facts through
// the merge_user_progress() function, which only ever adds badges and only
// ever raises the best streak. Every call is a no-op when signed out and
// returns null / false on error, so the app falls back to history-only
// figures if the migration hasn't been applied yet.

import { supabaseClient } from './supabase.js';
import { getCurrentUser } from './auth.js';
import { errorMessage } from './errors.js';

/** @typedef {import('./gamification.svelte.js').Lifetime} Lifetime */

/**
 * Fetch the signed-in account's Lifetime record. Returns an empty record
 * when the account has no row yet, and null when signed out or on error.
 * @returns {Promise<Lifetime | null>}
 */
export async function fetchProgress() {
  const user = getCurrentUser();
  if (!user) return null;

  try {
    const { data, error } = await supabaseClient
      .from('user_progress')
      .select('sessions, correct, perfect, best_streak, streak_day, streak_run, badges')
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) throw error;
    return {
      sessions: data?.sessions ?? 0,
      correct: data?.correct ?? 0,
      perfect: data?.perfect ?? 0,
      bestStreak: data?.best_streak ?? 0,
      streakDay: data?.streak_day ?? null,
      streakRun: data?.streak_run ?? 0,
      badges: data?.badges && typeof data.badges === 'object' ? { ...data.badges } : {},
    };
  } catch (e) {
    console.error('progress fetch failed:', errorMessage(e));
    return null;
  }
}

/**
 * Merge earned badges and streak facts into the account's row. Never throws.
 * @param {Pick<Lifetime, 'bestStreak' | 'streakDay' | 'streakRun' | 'badges'>} facts
 * @returns {Promise<boolean | null>} true = merged, false = failed, null = signed out
 */
export async function mergeProgress({ bestStreak, streakDay, streakRun, badges }) {
  if (!getCurrentUser()) return null;

  try {
    const { error } = await supabaseClient.rpc('merge_user_progress', {
      p_best_streak: bestStreak,
      p_streak_day: streakDay,
      p_streak_run: streakRun,
      p_badges: badges,
    });
    if (error) throw error;
    return true;
  } catch (e) {
    console.error('progress merge failed:', errorMessage(e));
    return false;
  }
}
