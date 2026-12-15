import { describe, expect, it } from 'vitest';
import { createRefusalCounter } from './refusals';

function counter() {
  let clock = Date.parse('2026-12-01T08:00:00.000Z');
  const c = createRefusalCounter({ now: () => new Date(clock) });
  return { c, advance: (ms: number) => (clock += ms) };
}

describe('createRefusalCounter', () => {
  it('starts empty, with the time it began', () => {
    expect(counter().c.summary()).toEqual({ since: '2026-12-01T08:00:00.000Z', counts: [] });
  });

  it('counts per code and remembers the last time', () => {
    const { c, advance } = counter();
    c.note('not_listed');
    advance(60_000);
    c.note('not_listed');
    advance(60_000);
    c.note('disabled');
    expect(c.summary().counts).toEqual([
      { code: 'not_listed', count: 2, lastAt: '2026-12-01T08:01:00.000Z' },
      { code: 'disabled', count: 1, lastAt: '2026-12-01T08:02:00.000Z' },
    ]);
  });

  it('lists codes in a stable order, whatever order they were noted in', () => {
    const { c } = counter();
    for (const code of ['unverified_email', 'no_email', 'disabled', 'identity_mismatch', 'not_listed'] as const) c.note(code);
    expect(c.summary().counts.map((entry) => entry.code)).toEqual(['not_listed', 'identity_mismatch', 'disabled', 'no_email', 'unverified_email']);
  });

  it('holds codes, counts and times only', () => {
    const { c } = counter();
    c.note('not_listed');
    const summary = c.summary();
    expect(Object.keys(summary).sort()).toEqual(['counts', 'since']);
    expect(Object.keys(summary.counts[0]).sort()).toEqual(['code', 'count', 'lastAt']);
  });

  it('gives a copy: changing a summary does not change the count', () => {
    const { c } = counter();
    c.note('disabled');
    c.summary().counts[0].count = 99;
    expect(c.summary().counts[0].count).toBe(1);
  });
});
