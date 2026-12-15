import 'server-only';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readAccessSetting } from '@/server/access-gate';
import { isHostedCopy } from '@/server/hosted';
import type { AgentBackground } from '@/shared/contracts';

// Background reading the workspace owner keeps beside the app, never in the repository: one
// `<agent id>.md` per agent in a local folder (default `.data/background`, which git ignores).
// It may hold material that must not be published, so it is read at runtime, only from that
// folder. Only its demo questions are sent to the browser as they are (see toPublicAgent); the
// agent's answers may still quote the text, which the prompt asks it not to reproduce.

/** Longest background text an agent carries in every prompt, in characters (about 15,000 tokens). */
export const BACKGROUND_MAX_CHARS = 60_000;
/** Most demo questions one background file may offer. */
export const BACKGROUND_MAX_QUESTIONS = 3;
const QUESTION_MAX_CHARS = 300;
const TITLE_MAX_CHARS = 200;
const DEMO_HEADING = /^##\s+Demo questions\s*:?\s*$/i;
/** A file this many bytes or more is not read at all (UTF-8 text at the limit can take up to 4 bytes a character). */
const MAX_FILE_BYTES = BACKGROUND_MAX_CHARS * 4 + 8_192;

export type ParsedBackground = { ok: true; background: AgentBackground } | { ok: false; reason: string };
export type BackgroundRead = { kind: 'none' } | { kind: 'ok'; background: AgentBackground } | { kind: 'skipped'; reason: string };

/** The option, else env AGENT_BACKGROUND_DIR, else `.data/background`, resolved from process.cwd(). */
export function resolveBackgroundDir(optionsDir?: string): string {
  const fromEnv = process.env.AGENT_BACKGROUND_DIR?.trim();
  return resolve(/* turbopackIgnore: true */ process.cwd(), optionsDir ?? (fromEnv ? fromEnv : join('.data', 'background')));
}

/**
 * A background file: the first line `# Title`, then the text. An optional `## Demo questions`
 * section lists questions (`- ...`) that the agent's 1:1 room offers as starter prompts; that
 * section is left out of the text the agent reads.
 */
export function parseBackground(raw: string): ParsedBackground {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  const titleMatch = first === -1 ? null : /^#\s+(.+?)\s*$/.exec(lines[first]);
  if (titleMatch === null) return { ok: false, reason: 'the first line must be a "# Title" heading' };
  const title = titleMatch[1];
  if (title.length > TITLE_MAX_CHARS) return { ok: false, reason: `the title is longer than ${TITLE_MAX_CHARS} characters` };

  const body: string[] = [];
  const demoQuestions: string[] = [];
  let inDemo = false;
  for (const line of lines.slice(first + 1)) {
    if (DEMO_HEADING.test(line)) {
      inDemo = true;
      continue;
    }
    if (inDemo && /^#{1,2}\s/.test(line)) {
      inDemo = false;
      body.push('');
    }
    if (!inDemo) {
      body.push(line);
      continue;
    }
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    const question = item?.[1].trim();
    if (question) demoQuestions.push(question);
  }

  const text = body.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text === '') return { ok: false, reason: 'the file has a title but no text' };
  if (text.length > BACKGROUND_MAX_CHARS) return { ok: false, reason: `the text is longer than ${BACKGROUND_MAX_CHARS} characters` };
  if (demoQuestions.length > BACKGROUND_MAX_QUESTIONS) {
    return { ok: false, reason: `more than ${BACKGROUND_MAX_QUESTIONS} demo questions` };
  }
  if (demoQuestions.some((question) => question.length > QUESTION_MAX_CHARS)) {
    return { ok: false, reason: `a demo question is too long (over ${QUESTION_MAX_CHARS} characters)` };
  }
  return { ok: true, background: { title, text, demoQuestions } };
}

/**
 * Whether background reading may be loaded at all: only on a local copy without sign-in. A hosted notice blocks it, and so
 * does sign-in that is on or misconfigured (a copy people reach over a network). Anything but a plain "off" fails closed.
 */
export function backgroundReadingAllowed(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return !isHostedCopy(env) && readAccessSetting(env).state === 'off';
}

/**
 * `<dir>/<id>.md`: none when the folder or the file does not exist; skipped (with the reason) when it cannot be read or parsed.
 * On a copy that is not local-without-sign-in it is always none and no file is touched (see below).
 */
export function readBackground(dir: string, id: string, env: Readonly<Record<string, string | undefined>> = process.env): BackgroundRead {
  // Hard guard, failing closed: storage and settings on a copy shared with a team are readable by a whole group, so private
  // background reading must never be loaded there, whatever AGENT_BACKGROUND_DIR says. It works only on the owner's local
  // copy, which runs without sign-in; a hosted notice, or sign-in on or misconfigured, ignores it silently.
  if (!backgroundReadingAllowed(env)) return { kind: 'none' };
  const file = join(dir, `${id}.md`);
  let raw: string;
  try {
    const stats = statSync(file);
    if (!stats.isFile()) return { kind: 'skipped', reason: 'cannot read the file (not a regular file)' };
    if (stats.size >= MAX_FILE_BYTES) return { kind: 'skipped', reason: `the file is too large (${stats.size} bytes)` };
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'none' };
    return { kind: 'skipped', reason: `cannot read the file (${code ?? String(error)})` };
  }
  const parsed = parseBackground(raw);
  return parsed.ok ? { kind: 'ok', background: parsed.background } : { kind: 'skipped', reason: parsed.reason };
}
