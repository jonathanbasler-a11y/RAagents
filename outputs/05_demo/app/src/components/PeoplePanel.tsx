'use client';

import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react';
import { createAccountsClient, type AccountsApi } from '@/client/accounts-client';
import type { ApiResult } from '@/client/chat-client';
import {
  checkEmail,
  checkUsername,
  normalizeEmail,
  normalizeUsername,
  type CountedRefusal,
  type OneTimePasswordResponse,
  type PersonSummary,
  type RefusalSummary,
  type SignInMethod,
} from '@/shared/accounts';
import { invitationMail } from '@/shared/invitation';

// The People page of a hosted copy with sign-in: the admin creates people, resets a password, disables and enables. A
// one-time password is shown once, in a box the admin closes; it lives only in this component's state, never in a URL,
// a provider or storage, so after Done or a reload it is gone and a lost one means another reset.

const defaultClient = createAccountsClient();

function formatDate(iso: string | null): string {
  if (iso === null) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

function statusText(person: PersonSummary): string {
  switch (person.status) {
    case 'active':
      return 'Active';
    case 'waiting':
      return `Waiting for their own password (until ${formatDate(person.oneTimeExpiresAt)})`;
    case 'expired':
      return 'One-time password expired: reset it';
    case 'invited':
      return 'Has not signed in yet';
    case 'disabled':
      return 'Disabled';
  }
}

function roleText(person: PersonSummary): string {
  if (person.managedBy === 'server') return 'Admin, set in the server settings';
  return person.role === 'admin' ? 'Admin' : 'Member';
}

/** Plain words for each counted refusal. */
const REFUSAL_WORDS: Record<CountedRefusal, string> = {
  not_listed: 'Not on the list',
  identity_mismatch: 'Linked to a different company account',
  disabled: 'A disabled person tried to sign in',
  no_email: 'The provider sent no e-mail address',
  unverified_email: 'E-mail not verified at the provider',
};

type Pending = { username: string; action: 'reset' | 'disable' | 'reinvite' } | null;

/** The label of the row button that asked for this confirmation. */
const askingButton = ({ username, action }: NonNullable<Pending>) =>
  action === 'reset' ? `Reset password for ${username}` : action === 'reinvite' ? `Re-invite ${username}` : `Disable ${username}`;

const CONFIRMATION = {
  reset: { label: (name: string) => `Reset the password of ${name}`, text: (name: string) => `Reset the password of ${name}? Their current password stops working and they are signed out everywhere.`, button: 'Confirm reset' },
  disable: { label: (name: string) => `Disable ${name}`, text: (name: string) => `Disable ${name}? They are signed out everywhere and cannot sign in until you enable them again.`, button: 'Confirm disable' },
  reinvite: {
    label: (name: string) => `Re-invite ${name}`,
    text: (name: string) =>
      `Re-invite ${name}? The company identity linked to ${name} is cleared and they are signed out everywhere; their next company sign-in links the identity it brings. Use it when their account at the provider changed.`,
    button: 'Confirm re-invite',
  },
} as const;
type Shown = { username: string; oneTimePassword: string; expiresAt: string } | null;
type Failure = { message: string; correlationId: string | null } | null;

export function PeoplePanel({ client = defaultClient }: { client?: AccountsApi }) {
  const [people, setPeople] = useState<PersonSummary[] | undefined>(undefined);
  /** How people sign in to this copy, as the server says; unknown (and no form shown) until the list has loaded. */
  const [signIn, setSignIn] = useState<SignInMethod | undefined>(undefined);
  /** With company sign-in: the text of the provider button (for the invitation) and the refused sign-ins counted so far. */
  const [companyLabel, setCompanyLabel] = useState<string | undefined>(undefined);
  const [refusals, setRefusals] = useState<RefusalSummary | undefined>(undefined);
  /** The row whose invitation was just copied (or could not be); its live region says so. Cleared on a reload and after a few seconds. */
  const [invitationNote, setInvitationNote] = useState<{ username: string; failed: boolean } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [shown, setShown] = useState<Shown>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadRequest, setLoadRequest] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const shownRef = useRef<HTMLDivElement>(null);
  /** The label of the row button that gets the focus back once the row's buttons can take it again. */
  const returnFocusRef = useRef<string | null>(null);

  const fetchPeople = useEffectEvent(() => client.listPeople());

  useEffect(() => {
    let cancelled = false;
    void fetchPeople().then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setPeople(result.data.people);
        setSignIn(result.data.signIn);
        setCompanyLabel(result.data.companyLabel);
        setRefusals(result.data.refusals);
        setLoadError(null);
        setInvitationNote(null);
      } else {
        setLoadError(result.message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadRequest]);

  // "Copied" goes after a few seconds; the timer is cleared on unmount or when the note changes. A failure stays until the
  // next copy or reload: it tells the admin what to do instead, and four seconds is too short to read it.
  useEffect(() => {
    if (invitationNote === null || invitationNote.failed) return;
    const timer = setTimeout(() => setInvitationNote(null), 4000);
    return () => clearTimeout(timer);
  }, [invitationNote]);

  const reload = () => setLoadRequest((count) => count + 1);

  // The confirmation and the one-time password appear above the table, perhaps out of view: move focus (and the view)
  // to them, so a click on a row's button never seems to do nothing and a screen reader announces them. The confirmation
  // opens on Cancel, so a held Enter cannot confirm a reset or a disable.
  useEffect(() => {
    if (pending === null) return;
    cancelRef.current?.focus();
    cancelRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [pending]);
  useEffect(() => {
    if (shown === null) return;
    shownRef.current?.focus();
    shownRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [shown]);

  // When a confirmation closes or an action ends, its buttons are gone or were disabled: focus goes back to the row
  // button that started it, once the row's buttons are enabled again, so a keyboard user does not land on the page itself.
  // After a disable or an enable, that same button, renamed, keeps it.
  useEffect(() => {
    const label = returnFocusRef.current;
    if (label === null || busy) return;
    returnFocusRef.current = null;
    const buttons = Array.from(sectionRef.current?.querySelectorAll('button') ?? []);
    buttons.find((button) => button.getAttribute('aria-label') === label)?.focus();
  }, [busy, pending]);

  const closeShown = () => {
    setShown(null);
    nameRef.current?.focus();
  };

  const fail = (result: Extract<ApiResult<unknown>, { ok: false }>) =>
    setFailure({ message: result.message, correlationId: result.error?.correlationId ?? null });

  const show = (data: OneTimePasswordResponse) => {
    // The box with the one-time password takes the focus instead.
    returnFocusRef.current = null;
    setCopied(false);
    setShown({ username: data.person.username, oneTimePassword: data.oneTimePassword, expiresAt: data.expiresAt });
  };

  async function create(event: FormEvent) {
    event.preventDefault();
    if (signIn === 'company') {
      const check = checkEmail(normalizeEmail(name));
      if (!check.ok) {
        setNameError(check.message);
        return;
      }
      setNameError(null);
      setFailure(null);
      setBusy(true);
      // The server normalizes the address too; no password is made for a person who signs in with the company account.
      const result = await client.addPersonByCompanyEmail(name);
      setBusy(false);
      if (!result.ok) {
        fail(result);
        return;
      }
      setName('');
      reload();
      return;
    }
    const username = normalizeUsername(name);
    const check = checkUsername(username);
    if (!check.ok) {
      setNameError(check.message);
      return;
    }
    setNameError(null);
    setFailure(null);
    setBusy(true);
    const result = await client.createPerson(username);
    setBusy(false);
    if (!result.ok) {
      fail(result);
      return;
    }
    setName('');
    show(result.data);
    reload();
  }

  async function confirm() {
    if (pending === null) return;
    const { username, action } = pending;
    returnFocusRef.current = askingButton(pending);
    setPending(null);
    setFailure(null);
    setBusy(true);
    if (action === 'reset') {
      const result = await client.resetPerson(username);
      setBusy(false);
      if (!result.ok) {
        fail(result);
        return;
      }
      show(result.data);
    } else if (action === 'reinvite') {
      const result = await client.reinviteCompanyPerson(username);
      setBusy(false);
      if (!result.ok) {
        fail(result);
        return;
      }
    } else {
      const result = await client.disablePerson(username);
      setBusy(false);
      if (!result.ok) {
        fail(result);
        return;
      }
    }
    reload();
  }

  async function enable(username: string) {
    returnFocusRef.current = `Enable ${username}`;
    setFailure(null);
    setBusy(true);
    const result = await client.enablePerson(username);
    setBusy(false);
    if (!result.ok) {
      fail(result);
      return;
    }
    reload();
  }

  async function copy() {
    if (shown === null) return;
    try {
      await navigator.clipboard.writeText(shown.oneTimePassword);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  // The invitation names the address this page is open on: read in the browser, so the repository holds no host. The
  // hosted notice is not available here, so the text carries none.
  const invitationFor = (person: PersonSummary) =>
    invitationMail({ to: person.email ?? person.username, appUrl: window.location.origin, companyLabel: companyLabel ?? 'Sign in' });

  async function copyInvitation(person: PersonSummary) {
    const { subject, body } = invitationFor(person);
    try {
      await navigator.clipboard.writeText(`${subject}\n\n${body}`);
      setInvitationNote({ username: person.username, failed: false });
    } catch {
      setInvitationNote({ username: person.username, failed: true });
    }
  }

  let list;
  if (people === undefined) {
    list =
      loadError !== null ? (
        <p role="alert">
          The list of people could not be loaded. {loadError}{' '}
          <button type="button" className="btn btn-quiet btn-sm" onClick={reload}>
            Retry
          </button>
        </p>
      ) : (
        <p aria-busy="true">Loading the people…</p>
      );
  } else {
    list = (
      <table className="people-table">
        <caption>Everyone with an account on this copy</caption>
        <thead>
          <tr>
            <th scope="col">Username</th>
            {signIn === 'company' ? <th scope="col">E-mail</th> : null}
            <th scope="col">Role</th>
            <th scope="col">Status</th>
            <th scope="col">Created</th>
            <th scope="col">Last sign-in</th>
            <th scope="col">Signed in now</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.username}>
              <td>{person.username}</td>
              {signIn === 'company' ? <td>{person.email ?? '—'}</td> : null}
              <td>{roleText(person)}</td>
              <td>{statusText(person)}</td>
              <td>
                {formatDate(person.createdAt)} by {person.createdBy}
              </td>
              <td>{formatDate(person.lastSignInAt)}</td>
              <td>{person.openSessions}</td>
              <td>
                {person.managedBy === 'server' ? null : (
                  <>
                    {person.signIn === 'company' && person.status === 'invited' ? (
                      <>
                        <a className="btn btn-quiet btn-sm" href={invitationFor(person).mailto} aria-label={`Send invitation to ${person.username}`}>
                          Send invitation
                        </a>{' '}
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          aria-label={`Copy invitation for ${person.username}`}
                          onClick={() => void copyInvitation(person)}
                        >
                          Copy invitation
                        </button>{' '}
                        <span aria-live="polite">
                          {invitationNote?.username === person.username
                            ? invitationNote.failed
                              ? 'Could not copy: use Send invitation, or copy the text by hand.'
                              : 'Copied'
                            : ''}
                        </span>{' '}
                      </>
                    ) : null}
                    {person.signIn === 'company' && person.status === 'active' ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          aria-label={`Re-invite ${person.username}`}
                          disabled={busy}
                          onClick={() => setPending({ username: person.username, action: 'reinvite' })}
                        >
                          Re-invite
                        </button>{' '}
                      </>
                    ) : null}
                    {person.signIn === 'company' ? null : (
                      <>
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          aria-label={`Reset password for ${person.username}`}
                          disabled={busy}
                          onClick={() => setPending({ username: person.username, action: 'reset' })}
                        >
                          Reset password
                        </button>{' '}
                      </>
                    )}
                    {person.status === 'disabled' ? (
                      <button type="button" className="btn btn-quiet btn-sm" aria-label={`Enable ${person.username}`} disabled={busy} onClick={() => void enable(person.username)}>
                        Enable
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-quiet btn-sm"
                        aria-label={`Disable ${person.username}`}
                        disabled={busy}
                        onClick={() => setPending({ username: person.username, action: 'disable' })}
                      >
                        Disable
                      </button>
                    )}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <section className="people" aria-labelledby="people-title" ref={sectionRef}>
      <div className="screen-head">
        <h1 id="people-title">People</h1>
        {signIn === 'company' ? (
          <p className="lede">
            Everyone who can sign in to this copy, with their company account. Add a person by their company e-mail address; nobody else can enter. Disabling
            a person signs them out everywhere at once.
          </p>
        ) : (
          <p className="lede">
            Everyone who can sign in to this copy. Create a person here and send them their one-time password privately; at the first sign-in they choose
            their own. Resetting a password or disabling a person signs them out everywhere at once.
          </p>
        )}
        <p className="note">Everyone signed in works in the same workspace and sees all of its chats.</p>
      </div>
      {failure === null ? null : (
        <p role="alert">
          {failure.message}
          {failure.correlationId === null ? '' : ` (correlation ${failure.correlationId})`}
        </p>
      )}
      {signIn === undefined ? null : (
        <form className="people-add" onSubmit={(event) => void create(event)}>
          <label htmlFor="new-person">{signIn === 'company' ? 'Company e-mail of the new person' : 'Username of the new person'}</label>
          <input
            id="new-person"
            ref={nameRef}
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={nameError !== null}
            aria-describedby={nameError === null ? undefined : 'new-person-error'}
          />
          <button type="submit" className="btn btn-sm" disabled={busy}>
            {signIn === 'company' ? 'Add' : 'Create'}
          </button>
          {nameError === null ? null : (
            <p id="new-person-error" className="field-error">
              {nameError}
            </p>
          )}
        </form>
      )}
      {pending === null ? null : (
        <div className="people-confirm" role="group" aria-label={CONFIRMATION[pending.action].label(pending.username)}>
          <p>{CONFIRMATION[pending.action].text(pending.username)}</p>
          <button type="button" className="btn btn-sm" onClick={() => void confirm()}>
            {CONFIRMATION[pending.action].button}
          </button>{' '}
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            ref={cancelRef}
            onClick={() => {
              returnFocusRef.current = askingButton(pending);
              setPending(null);
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {shown === null ? null : (
        <div className="people-dialog" role="dialog" aria-labelledby="one-time-title" aria-describedby="one-time-text" tabIndex={-1} ref={shownRef}>
          <h2 id="one-time-title">One-time password for {shown.username}</h2>
          <p className="one-time-password">{shown.oneTimePassword}</p>
          <p id="one-time-text">
            Shown only now. Send it to {shown.username} privately. It works until {formatDate(shown.expiresAt)}; at the first sign-in they choose their own
            password.
          </p>
          <button type="button" className="btn btn-sm" onClick={() => void copy()}>
            Copy
          </button>{' '}
          <span aria-live="polite">{copied ? 'Copied' : ''}</span>{' '}
          <button type="button" className="btn btn-quiet btn-sm" onClick={closeShown}>
            Done
          </button>
        </div>
      )}
      {people !== undefined && loadError !== null ? (
        <p role="alert">
          The list of people could not be refreshed. {loadError}{' '}
          <button type="button" className="btn btn-quiet btn-sm" onClick={reload}>
            Retry
          </button>
        </p>
      ) : null}
      {refusals === undefined ? null : (
        <div className="people-refusals">
          {refusals.counts.length === 0 ? (
            <p>Refused company sign-ins since {formatDate(refusals.since)}: none.</p>
          ) : (
            <>
              <p>Refused company sign-ins since {formatDate(refusals.since)}:</p>
              <ul>
                {refusals.counts.map((entry) => (
                  <li key={entry.code}>
                    {REFUSAL_WORDS[entry.code]}: {entry.count} (last {formatDate(entry.lastAt)})
                  </li>
                ))}
              </ul>
              {refusals.counts.some((entry) => entry.code === 'not_listed') ? (
                <p className="note">
                  Usually their company login reports a different address than the one added here. Ask them which address it shows, add that address, and
                  disable the old entry.
                </p>
              ) : null}
            </>
          )}
          <p className="note">The count starts again when the server restarts.</p>
        </div>
      )}
      {list}
    </section>
  );
}
