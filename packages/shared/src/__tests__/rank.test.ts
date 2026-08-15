import { describe, expect, it } from 'vitest';
import {
  MAX_RANK_LENGTH,
  RankError,
  RankExhaustedError,
  compareRank,
  initialRanks,
  isValidRank,
  rankBetween,
  rebalanceRanks,
  sortByRank,
} from '../rank.js';

/**
 * Ranking (§3, §8.3). The invariant under test is the one the board depends on: a rank
 * is a base-36 fraction that sorts with plain string comparison, and inserting between
 * two cards writes one row rather than renumbering a column.
 */

describe('rank validity', () => {
  it('rejects the strings that would break midpoint insertion', () => {
    expect(isValidRank('')).toBe(false);
    // A trailing zero means two different strings denote the same number.
    expect(isValidRank('a0')).toBe(false);
    expect(isValidRank('a-b')).toBe(false);
    expect(isValidRank('A')).toBe(false);
    expect(isValidRank('a')).toBe(true);
    expect(isValidRank('0a')).toBe(true);
  });

  it('refuses to insert between ranks given in the wrong order', () => {
    expect(() => rankBetween('m', 'c')).toThrow(RankError);
    expect(() => rankBetween('m', 'm')).toThrow(RankError);
    expect(() => rankBetween('a0', null)).toThrow(RankError);
  });
});

describe('midpoint insertion', () => {
  it('lands strictly between its neighbours, at both ends and in the middle', () => {
    const top = rankBetween(null, 'm');
    expect(top < 'm').toBe(true);

    const bottom = rankBetween('m', null);
    expect(bottom > 'm').toBe(true);

    const middle = rankBetween('c', 'm');
    expect(middle > 'c' && middle < 'm').toBe(true);

    for (const rank of [top, bottom, middle]) expect(isValidRank(rank)).toBe(true);
  });

  it('keeps splitting the same gap without ever colliding', () => {
    let low = 'c';
    const high = 'd'; // adjacent leading digits: the tightest gap there is
    const seen = new Set<string>([low, high]);

    for (let i = 0; i < 40; i++) {
      const next = rankBetween(low, high);
      expect(next > low && next < high).toBe(true);
      expect(seen.has(next)).toBe(false);
      seen.add(next);
      low = next;
    }
  });

  it('asks for a rebalance rather than returning an unusable rank', () => {
    // Drive the gap down until precision runs out; it must end in the typed error.
    let low = 'c';
    const high = 'd';
    let threw: unknown = null;
    for (let i = 0; i < 200; i++) {
      try {
        low = rankBetween(low, high);
      } catch (error) {
        threw = error;
        break;
      }
      expect(low.length).toBeLessThanOrEqual(MAX_RANK_LENGTH);
    }
    expect(threw).toBeInstanceOf(RankExhaustedError);
  });
});

describe('initial and rebalanced ranks', () => {
  it('produces a strictly increasing, valid sequence', () => {
    for (const count of [1, 2, 5, 50, 500]) {
      const ranks = initialRanks(count);
      expect(ranks).toHaveLength(count);
      for (const rank of ranks) expect(isValidRank(rank)).toBe(true);
      for (let i = 1; i < ranks.length; i++) {
        expect(compareRank(ranks[i - 1]!, ranks[i]!)).toBe(-1);
      }
    }
    expect(initialRanks(0)).toEqual([]);
  });

  it('leaves room to insert above the first and below the last', () => {
    const ranks = initialRanks(10);
    expect(rankBetween(null, ranks[0]!) < ranks[0]!).toBe(true);
    expect(rankBetween(ranks[9]!, null) > ranks[9]!).toBe(true);
  });

  it('rebalancing a column returns the same count in the same order', () => {
    const rebalanced = rebalanceRanks(7);
    expect(rebalanced).toHaveLength(7);
    expect([...rebalanced].sort()).toEqual(rebalanced);
  });
});

describe('sortByRank', () => {
  it('breaks ties by created_at then id, so the order is total', () => {
    const items = [
      { id: 'b', rank: 'm', created_at: '2026-01-01T00:00:00.000Z' },
      { id: 'a', rank: 'm', created_at: '2026-01-01T00:00:00.000Z' },
      { id: 'c', rank: 'm', created_at: '2025-01-01T00:00:00.000Z' },
      { id: 'd', rank: 'c', created_at: '2027-01-01T00:00:00.000Z' },
    ];
    expect(sortByRank(items).map((item) => item.id)).toEqual(['d', 'c', 'a', 'b']);
  });

  it('does not mutate its input', () => {
    const items = [
      { id: 'b', rank: 'm' },
      { id: 'a', rank: 'c' },
    ];
    sortByRank(items);
    expect(items.map((item) => item.id)).toEqual(['b', 'a']);
  });
});
