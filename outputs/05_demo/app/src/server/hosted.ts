import 'server-only';

/**
 * Whether this is the copy hosted for a team: `RAAGENTS_HOSTED_NOTICE` is set and not blank.
 * One definition, so the prompt rules and the local-only features cannot disagree about it.
 */
export function isHostedCopy(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.RAAGENTS_HOSTED_NOTICE ?? '').trim() !== '';
}
