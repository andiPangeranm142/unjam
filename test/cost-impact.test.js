// Tests for the cost impact sentence (src/lib/scoring.js).
// formatCostImpact turns the inputs scoreBlockCost already uses (blocker
// age, waiting count, deadline bucket) into one plain sentence about time
// lost. It never estimates money: Unjam has no cost-of-delay data, so the
// sentence reports days and issues only.

import { formatCostImpact, scoreBlockCost } from '../src/lib/scoring.js';

describe('formatCostImpact', () => {
  test('combines age, waiting count and deadline into one sentence', () => {
    expect(
      formatCostImpact({ ageDays: 6, waitingCount: 2, dueStatus: 'dueSoon7' }),
    ).toBe('Open 6 days, 2 issues waiting, due within 7 days');
  });

  test('uses singular day and issue for counts of one', () => {
    expect(formatCostImpact({ ageDays: 1, waitingCount: 1, dueStatus: 'none' })).toBe(
      'Open 1 day, 1 issue waiting',
    );
  });

  test('omits the waiting part when nothing is waiting', () => {
    expect(formatCostImpact({ ageDays: 12, waitingCount: 0, dueStatus: 'none' })).toBe(
      'Open 12 days',
    );
  });

  test('says the wait is past due instead of giving a deadline window', () => {
    expect(formatCostImpact({ ageDays: 12, waitingCount: 3, dueStatus: 'overdue' })).toBe(
      'Open 12 days, 3 issues waiting, past due',
    );
  });

  test('names the 30-day window for a dueSoon30 blocker', () => {
    expect(formatCostImpact({ ageDays: 3, waitingCount: 1, dueStatus: 'dueSoon30' })).toBe(
      'Open 3 days, 1 issue waiting, due within 30 days',
    );
  });

  test('says the waiting count is unknown instead of guessing one', () => {
    expect(formatCostImpact({ ageDays: 4, waitingCount: null, dueStatus: 'none' })).toBe(
      'Open 4 days, waiting count unknown',
    );
  });

  test('never mentions money', () => {
    const sentence = formatCostImpact({ ageDays: 40, waitingCount: 9, dueStatus: 'overdue' });
    expect(sentence).not.toMatch(/\$|€|£|Rp|USD|dollar|rupiah|cost/i);
  });
});

describe('scoreBlockCost impact field', () => {
  test('every scored cost carries the impact sentence', () => {
    const result = scoreBlockCost({
      ageDays: 6,
      waitingCount: 2,
      dueStatus: 'dueSoon7',
      priority: 'High',
    });
    expect(result.impact).toBe('Open 6 days, 2 issues waiting, due within 7 days');
  });

  test('the impact sentence does not change the score, label or reasons', () => {
    const result = scoreBlockCost({
      ageDays: 10,
      waitingCount: 2,
      dueStatus: 'dueSoon30',
      priority: 'Medium',
    });
    expect(result.total).toBe(52);
    expect(result.label).toBe('High');
    expect(result.reasons).toEqual(
      expect.arrayContaining(['Blocked for 10 days', '2 issues waiting on this blocker']),
    );
    expect(result.breakdown).toEqual({ age: 25, waiting: 16, deadline: 7, priority: 4 });
  });
});
