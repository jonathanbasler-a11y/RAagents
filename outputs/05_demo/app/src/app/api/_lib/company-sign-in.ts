import 'server-only';
import { safeNextPath, sessionCookieHeader } from '@/server/access-gate';
import { OIDC_COOKIE, type OidcFailure } from '@/server/accounts/oidc';
import { tokenHash } from '@/server/accounts/session-lookup';
import { IdentityMismatchError } from '@/server/accounts/store';
import { SESSION_TTL_MS, type CountedRefusal } from '@/shared/accounts';
import type { AccountDeps } from './account-deps';
import { cookieFrom, plainText, seeOther } from './account-http';
import { SIGN_IN_LIMITS } from './sign-in';

// Company sign-in's two routes (src/server/accounts/oidc.ts does the provider's part). The start sends the browser to
// the provider and keeps the sign-in in progress on the server; the browser holds only its id, in a __Host- cookie that
// lives 10 minutes. The callback takes that sign-in once, has the provider's answer checked, finds the person on the
// People page by e-mail, binds or checks their identity, and opens a session exactly as the password sign-in does. Every
// refusal goes back to the login page with a code; no session is opened and the sign-in cookie is cleared. The log gets
// codes only: never an e-mail, a name, a subject, a code or a token.

const SIGN_IN_COOKIE_MAX_AGE_SECONDS = 600;
const CLEAR_SIGN_IN_COOKIE = `${OIDC_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
const TRANSACTION_ID = /^[A-Za-z0-9_-]{43}$/;

export type CompanySignInRefusal = Exclude<OidcFailure, 'expired'> | 'not_listed' | 'disabled' | 'identity_mismatch' | 'stale' | 'many';

function signInCookie(id: string): string {
  // SameSite=Lax, not Strict: the provider sends the browser back with a top-level GET from its own site.
  return `${OIDC_COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SIGN_IN_COOKIE_MAX_AGE_SECONDS}`;
}

function backToLogin(error: string, next = '/'): Response {
  const query = new URLSearchParams({ error });
  if (next !== '/') query.set('next', next);
  return seeOther(`/login?${query.toString()}`, CLEAR_SIGN_IN_COOKIE);
}

const lastNoted = new WeakMap<object, number>();

/** A provider-side problem, at most once a minute: the code, nothing else. */
function noteProblem(log: AccountDeps['log'], code: string, nowMs: number): void {
  if (nowMs - (lastNoted.get(log) ?? Number.NEGATIVE_INFINITY) < 60_000) return;
  lastNoted.set(log, nowMs);
  log.warn(`[accounts] a company sign-in could not be completed: ${code}`);
}

const lastRefusalLogged = new WeakMap<object, number>();

/** Counts a refusal for the People page, and logs its code at most once a minute (its own limit, apart from noteProblem's): the code, nothing else. */
function noteRefusal(deps: AccountDeps, code: CountedRefusal, nowMs: number): void {
  deps.signInRefusals.note(code);
  if (nowMs - (lastRefusalLogged.get(deps.log) ?? Number.NEGATIVE_INFINITY) < 60_000) return;
  lastRefusalLogged.set(deps.log, nowMs);
  deps.log.warn(`[accounts] company sign-in refused: ${code}`);
}

/** The login page's answer to a refusal that is counted. */
function refuse(deps: AccountDeps, code: CountedRefusal, nowMs: number, next: string): Response {
  noteRefusal(deps, code, nowMs);
  return backToLogin(code, next);
}

export async function getCompanySignInStart(request: Request, deps: AccountDeps): Promise<Response> {
  const setting = deps.setting();
  if (setting.state === 'misconfigured') return seeOther('/login?error=setup');
  if (setting.state !== 'on' || setting.method !== 'oidc') return plainText(404, 'Not found.');
  const next = safeNextPath(new URL(request.url).searchParams.get('next'));
  const started = await deps.oidc.beginSignIn(setting.oidc, next);
  if (!started.ok) {
    noteProblem(deps.log, started.failure, deps.now().getTime());
    return backToLogin(started.failure, next);
  }
  deps.signInTransactions.put(started.transaction);
  return seeOther(started.url.href, signInCookie(started.transaction.id));
}

export async function getCompanySignInCallback(request: Request, deps: AccountDeps): Promise<Response> {
  const setting = deps.setting();
  if (setting.state === 'misconfigured') return seeOther('/login?error=setup', CLEAR_SIGN_IN_COOKIE);
  if (setting.state !== 'on' || setting.method !== 'oidc') return plainText(404, 'Not found.');
  const now = deps.now();
  const id = cookieFrom(request, OIDC_COOKIE);
  const query = new URL(request.url).searchParams;
  // Taken only with its own state: an answer to another start (a second tab) or a forged refusal leaves it in place.
  const transaction = id !== null && TRANSACTION_ID.test(id) ? deps.signInTransactions.take(id, query.get('state') ?? '', now.getTime()) : null;
  if (transaction === null) return backToLogin('stale');
  const next = transaction.next;

  const result = await deps.oidc.completeSignIn(setting.oidc, query, transaction);
  if (!result.ok) {
    if (result.failure === 'no_email' || result.failure === 'unverified_email') return refuse(deps, result.failure, now.getTime(), next);
    if (result.failure !== 'denied') noteProblem(deps.log, result.failure, now.getTime());
    return backToLogin(result.failure, next);
  }
  const { identity } = result;
  const store = deps.store();
  const account = store.findIdentityAccount(identity.email);
  // The admin of earlier settings is nobody (as countedSession says): only the admin the settings name signs in as admin.
  if (account === null || (account.managedBy === 'server' && account.username !== setting.admin.username)) {
    return refuse(deps, 'not_listed', now.getTime(), next);
  }
  if (account.disabled) {
    store.noteIdentityRefusal({ accountId: account.accountId, reason: 'disabled' });
    return refuse(deps, 'disabled', now.getTime(), next);
  }
  try {
    store.bindIdentity({ accountId: account.accountId, issuer: identity.issuer, subject: identity.subject, displayName: identity.displayName });
  } catch (error) {
    if (!(error instanceof IdentityMismatchError)) throw error;
    store.noteIdentityRefusal({ accountId: account.accountId, reason: 'identity_mismatch' });
    return refuse(deps, 'identity_mismatch', now.getTime(), next);
  }

  const opened = deps.signInThrottle.reserve([{ key: `opened:${account.accountId}`, limit: SIGN_IN_LIMITS.sessions }], now.getTime());
  if (opened === null) return backToLogin('many', next);
  const sessionToken = deps.newSessionToken();
  try {
    store.openSession({ accountId: account.accountId, tokenHash: tokenHash(sessionToken), expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString() });
  } catch (error) {
    opened.refund();
    // Disabled while the provider was being asked: the database refused the session. The same answer as any refusal.
    if (store.findIdentityAccount(identity.email)?.disabled) return refuse(deps, 'disabled', now.getTime(), next);
    throw error;
  }
  return seeOther(next, [sessionCookieHeader(sessionToken), CLEAR_SIGN_IN_COOKIE]);
}
