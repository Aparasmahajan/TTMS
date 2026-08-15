/**
 * Lexicographic ranking (LexoRank-style, base-36, midpoint insertion).
 *
 * A rank is the fractional part of a base-36 number in the open interval (0, 1):
 * "5" means 5/36, "51" means 5/36 + 1/1296. Ranks therefore compare with plain
 * string `<`, and inserting between two cards writes exactly one row instead of
 * renumbering a column.
 *
 * Invariant: a rank is non-empty and never ends in '0' — otherwise two distinct
 * strings would denote the same number and midpoint insertion could not terminate.
 */

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length; // 36

/** A rank longer than this means the column has been split too many times; rebalance instead. */
export const MAX_RANK_LENGTH = 40;

export class RankError extends Error {
  override name = 'RankError';
}

/** Thrown when a gap can no longer be split. The caller must rebalance the project's ranks. */
export class RankExhaustedError extends RankError {
  override name = 'RankExhaustedError';
}

export function isValidRank(rank: string): boolean {
  if (rank.length === 0 || rank.endsWith('0')) return false;
  for (const ch of rank) {
    if (!DIGITS.includes(ch)) return false;
  }
  return true;
}

function assertRank(rank: string, label: string): void {
  if (!isValidRank(rank)) throw new RankError(`Invalid ${label} rank: ${JSON.stringify(rank)}`);
}

/**
 * Returns a rank strictly between `prev` and `next`, either of which may be null
 * for an open end (top or bottom of the column).
 */
export function rankBetween(prev: string | null, next: string | null): string {
  const lo = prev ?? '';
  const hi = next;
  if (lo !== '') assertRank(lo, 'lower');
  if (hi !== null) assertRank(hi, 'upper');
  if (hi !== null && lo >= hi) {
    throw new RankError(`Ranks out of order: ${JSON.stringify(lo)} >= ${JSON.stringify(hi)}`);
  }
  const rank = midpoint(lo, hi);
  if (rank.length > MAX_RANK_LENGTH) {
    throw new RankExhaustedError(
      `Rank precision exhausted between ${JSON.stringify(lo)} and ${JSON.stringify(hi)}`,
    );
  }
  return rank;
}

/**
 * Strictly-between midpoint of two base-36 fractions. `b === null` means 1.0.
 * Both inputs must be free of trailing zeros; the result is too.
 */
function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new RankError('midpoint called out of order');

  if (b !== null) {
    // Share the common prefix, then recurse on the differing tails.
    let n = 0;
    while (n < b.length && (a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }

  const digitA = a.length > 0 ? DIGITS.indexOf(a[0]!) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]!) : BASE;

  if (digitB - digitA > 1) {
    // There is room for a digit strictly between the two leading digits.
    const mid = Math.round(0.5 * (digitA + digitB));
    return DIGITS[mid]!;
  }

  if (b !== null && b.length > 1) {
    // b has a tail, so b's leading digit alone is strictly below b and above a.
    return b.slice(0, 1);
  }

  // Leading digits are consecutive (or b is null): keep a's digit and descend.
  return DIGITS[digitA]! + midpoint(a.slice(1), null);
}

/** Encodes a fraction in (0,1) as a base-36 rank string with no trailing zeros. */
function encodeFraction(value: number, digits: number): string {
  let v = value;
  let out = '';
  for (let i = 0; i < digits; i++) {
    v *= BASE;
    const d = Math.floor(v);
    v -= d;
    out += DIGITS[Math.min(d, BASE - 1)]!;
  }
  out = out.replace(/0+$/, '');
  return out.length > 0 ? out : DIGITS[1]!;
}

/**
 * Evenly spaced ranks for `count` items — used by the seeder and by rebalancing.
 * Positions sit at i/(count+1) so inserts at both ends stay cheap.
 */
export function initialRanks(count: number): string[] {
  if (count <= 0) return [];
  const width = Math.max(3, Math.ceil(Math.log(count + 2) / Math.log(BASE)) + 2);
  const out: string[] = [];
  let previous = '';
  for (let i = 1; i <= count; i++) {
    let rank = encodeFraction(i / (count + 1), width);
    // Guarantee strict monotonicity even if two positions round to the same string.
    if (rank <= previous) rank = midpoint(previous, null);
    out.push(rank);
    previous = rank;
  }
  return out;
}

/** Recomputes every rank in a list, preserving the current order. */
export function rebalanceRanks(itemCount: number): string[] {
  return initialRanks(itemCount);
}

export function compareRank(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Sorts a copy by rank, falling back to created_at then id so the order is total. */
export function sortByRank<T extends { rank?: string | null; created_at?: string; id: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const ra = a.rank ?? '';
    const rb = b.rank ?? '';
    if (ra !== rb) return compareRank(ra, rb);
    const ca = a.created_at ?? '';
    const cb = b.created_at ?? '';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return a.id < b.id ? -1 : 1;
  });
}
