import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/svelte';

const { mockSession } = vi.hoisted(() => ({
  mockSession: { qa: [], current: 0, score: 0, results: [], isDefaultDeck: false, recorded: true },
}));
vi.mock('#lib/session.svelte.js', () => ({ session: mockSession }));

import Results from '../src/lib/components/Results.svelte';
import { q } from './helpers.js';
import { history, recordSession, resetProgress } from '../src/lib/history.svelte.js';
import { prefs } from '../src/lib/prefs.svelte.js';

describe('Results screen', () => {
  beforeEach(() => {
    mockSession.score = 0;
    mockSession.results = [];
    mockSession.recorded = true;
    localStorage.clear();
    resetProgress();
    prefs.dailyGoal = 3;
  });

  it('renders the score hero and per-question rows from session state', () => {
    mockSession.score = 1;
    mockSession.results = [
      { q: 'お名前は？', a: '田中です。', transcript: '田中です', correct: true },
      { q: 'お元気ですか？', a: '元気です。', transcript: '(skipped)', correct: false },
    ];

    const { container } = render(Results);
    // Phase 5d score card shows the percentage as the hero, with "N / total correct" beneath.
    expect(container.querySelector('#score-display').textContent).toBe('50%');
    expect(q(container, '#score-bar').style.width).toBe('50%');
    expect(container.textContent).toContain('1 / 2 correct');
    expect(container.textContent).toContain('Good effort');

    const rows = container.querySelectorAll('.result-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].classList.contains('c')).toBe(true);
    expect(rows[1].classList.contains('w')).toBe(true);
    expect(rows[1].textContent).toContain('(skipped)');
  });

  it('renders AI feedback breakdown cards with category tags', () => {
    mockSession.score = 0;
    mockSession.results = [{
      q: 'Q', a: 'A', transcript: 'B', correct: false,
      gradeResult: {
        source: 'groq',
        general_feedback: 'Close, but the particle is wrong.',
        breakdown: [{ original: 'は', corrected: 'が', category: 'Particle', explanation: 'Subject marker needed.' }],
      },
    }];

    const { container } = render(Results);
    expect(container.textContent).toContain('Close, but the particle is wrong.');
    const tag = container.querySelector('.rich-breakdown-tag');
    expect(tag.classList.contains('rich-tag-particle')).toBe(true);
    expect(container.textContent).toContain('Subject marker needed.');
  });

  it('renders local grading hints as tagged cards', () => {
    mockSession.results = [{
      q: 'Q', a: 'りんごをたべます', transcript: 'りんごがたべます', correct: false,
      gradeResult: {
        source: 'local',
        feedback: 'Answer did not match closely enough (local check).',
        hints: [{ category: 'Particle', explanation: 'Particle mismatch: expected particles "を" but heard "が".' }],
      },
    }];

    const { container } = render(Results);
    expect(container.textContent).toContain('Answer did not match closely enough');
    const tag = container.querySelector('.rich-breakdown-tag');
    expect(tag.textContent).toBe('Particle');
    expect(tag.classList.contains('rich-tag-particle')).toBe(true);
    expect(container.textContent).toContain('expected particles "を" but heard "が"');
  });

  it('renders local results without hints (older entries) as before', () => {
    mockSession.results = [{
      q: 'Q', a: 'A', transcript: 'B', correct: false,
      gradeResult: { source: 'local', feedback: 'Answer did not match closely enough (local check).' },
    }];

    const { container } = render(Results);
    expect(container.querySelector('.rich-breakdown-card')).toBeNull();
  });

  it('keeps the restart button for the app.js binding', () => {
    const { container } = render(Results);
    expect(container.querySelector('#btn-restart-app')).not.toBeNull();
  });

  describe('new badges and rewards', () => {
    // Three finished runs today: the third meets a daily goal of 3 and so
    // unlocks 目標達成.
    const threeRunsToday = () => {
      for (let i = 0; i < 3; i++) recordSession({ score: 5, total: 10, jlpt: 'N5' });
    };

    it('announces a badge the finished run just unlocked', () => {
      threeRunsToday();
      mockSession.score = 5;
      const { container } = render(Results);
      expect(container.textContent).toContain('目標達成');
      expect(container.querySelector('.reward-pair')).not.toBeNull();
    });

    it('announces nothing for a session ended early, even when the last finished run unlocked a badge', () => {
      threeRunsToday(); // then a session ended early, which records nothing
      mockSession.recorded = false;
      mockSession.score = 1;
      mockSession.results = [
        { q: 'Q1', a: 'A1', transcript: 'A1', correct: true },
        { q: 'Q2', a: 'A2', transcript: '(not reached)', correct: false },
      ];
      const { container } = render(Results);
      expect(container.querySelector('.badge-banner')).toBeNull();
      expect(container.textContent).not.toContain('目標達成');
      // No XP or daily-goal progress implied for a run that wasn't saved.
      expect(container.querySelector('.reward-pair')).toBeNull();
      expect(container.textContent).not.toMatch(/\+\d+ XP/);
      expect(container.textContent).toContain("doesn't count toward XP, your daily goal or badges");
    });

    it('uses the Daily goal setting for the goal badge', () => {
      prefs.dailyGoal = 5; // 3 runs today is short of a goal of 5
      threeRunsToday();
      const { container } = render(Results);
      expect(container.textContent).not.toContain('目標達成');
      expect(container.textContent).toContain('Daily goal 3/5');
    });

    it('does not announce a kept badge again when its run has left the history', () => {
      threeRunsToday(); // 目標達成 is earned and kept
      // The runs that earned it age out of the 100-run history.
      history.entries = [];
      localStorage.setItem('session_history', '[]');
      recordSession({ score: 5, total: 10, jlpt: 'N5' });
      const { container } = render(Results);
      expect(container.querySelector('.badge-banner')).toBeNull();
    });
  });
});
