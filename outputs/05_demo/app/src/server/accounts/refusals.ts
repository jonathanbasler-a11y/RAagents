import 'server-only';
import { COUNTED_REFUSALS, type CountedRefusal, type RefusalSummary } from '@/shared/accounts';

// A count of the company sign-ins the server refused, for the People page: without it a wrong address and a person who
// never tried look the same. It holds codes, counts and times only: never an e-mail, a name, a subject or a token. It is
// in memory, not in the database, on purpose: a new schema version would make a roll back to the previous image
// impossible (migrateChatSchema refuses a newer file). So the count starts again with the process, and the page says so.

export interface RefusalCounter {
  note(code: CountedRefusal): void;
  summary(): RefusalSummary;
}

export function createRefusalCounter({ now }: { now: () => Date }): RefusalCounter {
  const since = now().toISOString();
  const seen = new Map<CountedRefusal, { count: number; lastAt: string }>();
  return {
    note(code) {
      seen.set(code, { count: (seen.get(code)?.count ?? 0) + 1, lastAt: now().toISOString() });
    },
    summary() {
      const counts: RefusalSummary['counts'] = [];
      for (const code of COUNTED_REFUSALS) {
        const entry = seen.get(code);
        if (entry !== undefined) counts.push({ code, count: entry.count, lastAt: entry.lastAt });
      }
      return { since, counts };
    },
  };
}

const COUNTER_KEY = Symbol.for('hybrid-team-chat.sign-in-refusals');
type CounterHolder = { [COUNTER_KEY]?: RefusalCounter };

/**
 * The one counter of this process. It sits on globalThis, as the password hasher does (runtime.ts): the callback route
 * and the People route are different route bundles, and a module variable would be one copy in each. The count restarts
 * with the process.
 */
export function getRefusalCounter(): RefusalCounter {
  const holder = globalThis as CounterHolder;
  holder[COUNTER_KEY] ??= createRefusalCounter({ now: () => new Date() });
  return holder[COUNTER_KEY];
}
