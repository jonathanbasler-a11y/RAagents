// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountsApi } from '@/client/accounts-client';
import type { PersonSummary, RefusalSummary } from '@/shared/accounts';
import { PeoplePanel } from './PeoplePanel';

const ADMIN: PersonSummary = {
  username: 'admin',
  role: 'admin',
  managedBy: 'server',
  status: 'active',
  signIn: 'password',
  email: null,
  oneTimeExpiresAt: null,
  createdAt: '2026-10-29T08:00:00.000Z',
  createdBy: 'server',
  lastSignInAt: '2026-10-29T09:00:00.000Z',
  openSessions: 1,
};
const MEMBER: PersonSummary = {
  ...ADMIN,
  username: 'member-one',
  role: 'member',
  managedBy: 'app',
  status: 'waiting',
  oneTimeExpiresAt: '2026-11-05T08:00:00.000Z',
  createdBy: 'admin',
  lastSignInAt: null,
  openSessions: 0,
};

const ok = <T,>(data: T) => ({ ok: true as const, data });

function fakeClient(people: PersonSummary[] = [ADMIN, MEMBER], signIn: 'password' | 'company' = 'password') {
  return {
    listPeople: vi.fn<AccountsApi['listPeople']>().mockResolvedValue(ok({ people, signIn })),
    addPersonByCompanyEmail: vi.fn<AccountsApi['addPersonByCompanyEmail']>(),
    reinviteCompanyPerson: vi.fn<AccountsApi['reinviteCompanyPerson']>(),
    createPerson: vi.fn<AccountsApi['createPerson']>(),
    resetPerson: vi.fn<AccountsApi['resetPerson']>(),
    disablePerson: vi.fn<AccountsApi['disablePerson']>(),
    enablePerson: vi.fn<AccountsApi['enablePerson']>(),
  };
}

const row = async (username: string) => (await screen.findByRole('cell', { name: username })).closest('tr') as HTMLElement;

/** Puts back navigator.clipboard as it was before the test stubbed it. */
let restoreClipboard: (() => void) | undefined;

/** Stubs navigator.clipboard for one test. Call it after userEvent.setup(), which replaces the clipboard itself. */
function stubClipboard(writeText: ReturnType<typeof vi.fn>) {
  const before = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  restoreClipboard = () => {
    if (before === undefined) delete (navigator as { clipboard?: unknown }).clipboard;
    else Object.defineProperty(navigator, 'clipboard', before);
  };
}

afterEach(() => {
  restoreClipboard?.();
  restoreClipboard = undefined;
  vi.unstubAllGlobals();
});

describe('PeoplePanel with company sign-in', () => {
  it('shows no form until the server has said how people sign in', async () => {
    const client = fakeClient([], 'company');
    let answer: (value: Awaited<ReturnType<AccountsApi['listPeople']>>) => void = () => {};
    client.listPeople.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<PeoplePanel client={client} />);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    answer(ok({ people: [], signIn: 'company' as const }));
    expect(await screen.findByLabelText('Company e-mail of the new person')).toBeInTheDocument();
  });

  const COMPANY_ADMIN: PersonSummary = { ...ADMIN, signIn: 'company', email: 'owner@example.test' };
  const JANE: PersonSummary = { ...MEMBER, username: 'jane.doe', status: 'invited', signIn: 'company', email: 'jane.doe@example.test', oneTimeExpiresAt: null };

  it('adds a person by company e-mail and lists them, with no reset button and no one-time password', async () => {
    const client = fakeClient([COMPANY_ADMIN], 'company');
    client.addPersonByCompanyEmail.mockResolvedValue(ok({ person: JANE }));
    client.listPeople.mockResolvedValueOnce(ok({ people: [COMPANY_ADMIN], signIn: 'company' })).mockResolvedValue(ok({ people: [COMPANY_ADMIN, JANE], signIn: 'company' }));
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    const field = await screen.findByLabelText('Company e-mail of the new person');
    expect(screen.queryByLabelText('Username of the new person')).not.toBeInTheDocument();
    await user.type(field, 'Jane.Doe@Example.TEST');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(client.addPersonByCompanyEmail).toHaveBeenCalledWith('Jane.Doe@Example.TEST');
    expect(client.createPerson).not.toHaveBeenCalled();
    const jane = await row('jane.doe');
    expect(jane).toHaveTextContent('jane.doe@example.test');
    expect(jane).toHaveTextContent('Has not signed in yet');
    expect(within(jane).queryByRole('button', { name: /Reset password/ })).not.toBeInTheDocument();
    expect(within(jane).getByRole('button', { name: 'Disable jane.doe' })).toBeInTheDocument();
    expect(screen.queryByText(/one-time password/i)).not.toBeInTheDocument();
  });

  it('re-invites a person who signed in, after a confirmation, and not one who never did', async () => {
    const active: PersonSummary = { ...JANE, status: 'active' };
    const never: PersonSummary = { ...JANE, username: 'john', email: 'john@example.test' };
    const client = fakeClient([COMPANY_ADMIN, active, never], 'company');
    client.reinviteCompanyPerson.mockResolvedValue(ok({ person: JANE }));
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    expect(within(await row('john')).queryByRole('button', { name: /Re-invite/ })).not.toBeInTheDocument();
    await user.click(within(await row('jane.doe')).getByRole('button', { name: 'Re-invite jane.doe' }));
    expect(screen.getByText(/company identity linked to jane.doe is cleared/)).toBeInTheDocument();
    expect(client.reinviteCompanyPerson).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm re-invite' }));
    expect(client.reinviteCompanyPerson).toHaveBeenCalledWith('jane.doe');
  });

  it('shows the refusal when the e-mail is already on the list', async () => {
    const client = fakeClient([COMPANY_ADMIN], 'company');
    client.addPersonByCompanyEmail.mockResolvedValue({
      ok: false,
      status: 409,
      error: { error: 'email_taken', message: 'That e-mail address is already on the list.', correlationId: 'c-1' },
      message: 'That e-mail address is already on the list.',
    });
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);
    await user.type(await screen.findByLabelText('Company e-mail of the new person'), 'owner@example.test');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That e-mail address is already on the list.');
  });
});

describe('PeoplePanel', () => {
  it('says a person added by company e-mail has not signed in yet', async () => {
    const invited: PersonSummary = { ...MEMBER, username: 'jane.doe', status: 'invited', signIn: 'company', email: 'jane.doe@example.test', oneTimeExpiresAt: null };
    render(<PeoplePanel client={fakeClient([ADMIN, invited])} />);
    expect(await row('jane.doe')).toHaveTextContent('Has not signed in yet');
  });

  it('lists everyone with their status; the admin from the server settings has no actions', async () => {
    render(<PeoplePanel client={fakeClient()} />);

    expect(await screen.findByRole('heading', { level: 1, name: 'People' })).toBeInTheDocument();
    const admin = await row('admin');
    expect(admin).toHaveTextContent('Admin, set in the server settings');
    expect(within(admin).queryAllByRole('button')).toHaveLength(0);
    const member = await row('member-one');
    expect(member).toHaveTextContent(/Waiting for their own password \(until/);
    expect(within(member).getByRole('button', { name: 'Reset password for member-one' })).toBeInTheDocument();
    expect(within(member).getByRole('button', { name: 'Disable member-one' })).toBeInTheDocument();
  });

  it('creates a person and shows their one-time password once; Done removes it from the page', async () => {
    const client = fakeClient();
    const created = { ...MEMBER, username: 'member-two' };
    client.createPerson.mockResolvedValue(ok({ person: created, oneTimePassword: 'k7qm-2xvd-9hpt-4wcn', expiresAt: '2026-11-05T08:00:00.000Z' }));
    client.listPeople.mockResolvedValueOnce(ok({ signIn: 'password' as const, people: [ADMIN, MEMBER] })).mockResolvedValue(ok({ signIn: 'password' as const, people: [ADMIN, MEMBER, created] }));
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    await user.type(await screen.findByLabelText('Username of the new person'), 'Member-Two');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(client.createPerson).toHaveBeenCalledWith('member-two');
    const dialog = await screen.findByRole('dialog', { name: 'One-time password for member-two' });
    expect(dialog).toHaveTextContent('k7qm-2xvd-9hpt-4wcn');
    expect(dialog).toHaveTextContent(/Shown only now/);
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('k7qm-2xvd-9hpt-4wcn');
    expect(await row('member-two')).toBeInTheDocument();
  });

  it('copies the one-time password and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const client = fakeClient();
    client.createPerson.mockResolvedValue(ok({ person: { ...MEMBER, username: 'member-two' }, oneTimePassword: 'k7qm-2xvd-9hpt-4wcn', expiresAt: 'x' }));
    const user = userEvent.setup();
    stubClipboard(writeText);
    render(<PeoplePanel client={client} />);

    await user.type(await screen.findByLabelText('Username of the new person'), 'member-two');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await user.click(await screen.findByRole('button', { name: 'Copy' }));

    expect(writeText).toHaveBeenCalledWith('k7qm-2xvd-9hpt-4wcn');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('checks the username as typed and sends nothing the server would refuse', async () => {
    const client = fakeClient();
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    await user.type(await screen.findByLabelText('Username of the new person'), 'with space');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(screen.getByText(/2 to 32 characters/)).toBeInTheDocument();
    expect(client.createPerson).not.toHaveBeenCalled();
  });

  it('asks before a reset, then shows the new one-time password', async () => {
    const client = fakeClient();
    client.resetPerson.mockResolvedValue(ok({ person: MEMBER, oneTimePassword: 'zzzz-yyyy-xxxx-wwww', expiresAt: 'x' }));
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    await user.click(within(await row('member-one')).getByRole('button', { name: 'Reset password for member-one' }));
    expect(client.resetPerson).not.toHaveBeenCalled();
    expect(screen.getByText(/current password stops working and they are signed out everywhere/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm reset' }));

    expect(client.resetPerson).toHaveBeenCalledWith('member-one');
    expect(await screen.findByRole('dialog', { name: 'One-time password for member-one' })).toHaveTextContent('zzzz-yyyy-xxxx-wwww');
  });

  it('asks before disabling, then shows the person disabled with a way to enable them again', async () => {
    const client = fakeClient();
    client.disablePerson.mockResolvedValue(ok({ person: { ...MEMBER, status: 'disabled' } }));
    client.listPeople.mockResolvedValueOnce(ok({ signIn: 'password' as const, people: [ADMIN, MEMBER] })).mockResolvedValue(ok({ signIn: 'password' as const, people: [ADMIN, { ...MEMBER, status: 'disabled' }] }));
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    await user.click(within(await row('member-one')).getByRole('button', { name: 'Disable member-one' }));
    await user.click(screen.getByRole('button', { name: 'Confirm disable' }));

    expect(client.disablePerson).toHaveBeenCalledWith('member-one');
    await waitFor(async () => expect(within(await row('member-one')).getByRole('button', { name: 'Enable member-one' })).toBeInTheDocument());
  });

  it('moves focus to the confirmation (to Cancel, so a held Enter cannot confirm it), then to the box with the one-time password', async () => {
    const client = fakeClient();
    client.resetPerson.mockResolvedValue(ok({ person: MEMBER, oneTimePassword: 'zzzz-yyyy-xxxx-wwww', expiresAt: 'x' }));
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    await user.click(within(await row('member-one')).getByRole('button', { name: 'Reset password for member-one' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Confirm reset' }));
    const dialog = await screen.findByRole('dialog', { name: 'One-time password for member-one' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.getByLabelText('Username of the new person')).toHaveFocus();
  });

  it('gives focus back to the row: after Cancel to the button that asked, after a disable to that button, now Enable', async () => {
    const client = fakeClient();
    client.disablePerson.mockResolvedValue(ok({ person: { ...MEMBER, status: 'disabled' } }));
    client.listPeople.mockResolvedValueOnce(ok({ signIn: 'password' as const, people: [ADMIN, MEMBER] })).mockResolvedValue(ok({ signIn: 'password' as const, people: [ADMIN, { ...MEMBER, status: 'disabled' }] }));
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);
    const member = await row('member-one');

    await user.click(within(member).getByRole('button', { name: 'Disable member-one' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(within(member).getByRole('button', { name: 'Disable member-one' })).toHaveFocus();

    await user.click(within(member).getByRole('button', { name: 'Disable member-one' }));
    await user.click(screen.getByRole('button', { name: 'Confirm disable' }));
    await waitFor(() => expect(within(member).getByRole('button', { name: 'Enable member-one' })).toHaveFocus());
  });

  it('gives focus back to the button that asked when the action fails', async () => {
    const client = fakeClient();
    client.resetPerson.mockResolvedValue({ ok: false, status: 409, error: null, message: 'The reset was refused.' });
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);
    const member = await row('member-one');

    await user.click(within(member).getByRole('button', { name: 'Reset password for member-one' }));
    await user.click(screen.getByRole('button', { name: 'Confirm reset' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The reset was refused.');
    await waitFor(() => expect(within(member).getByRole('button', { name: 'Reset password for member-one' })).toHaveFocus());
  });

  it('says so when the list cannot be refreshed after an action, instead of showing the old rows as current', async () => {
    const client = fakeClient();
    client.disablePerson.mockResolvedValue(ok({ person: { ...MEMBER, status: 'disabled' } }));
    client.listPeople
      .mockResolvedValueOnce(ok({ signIn: 'password' as const, people: [ADMIN, MEMBER] }))
      .mockResolvedValueOnce({ ok: false, status: 401, error: null, message: 'Sign in first.' });
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    await user.click(within(await row('member-one')).getByRole('button', { name: 'Disable member-one' }));
    await user.click(screen.getByRole('button', { name: 'Confirm disable' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The list of people could not be refreshed. Sign in first.');
  });

  it('shows the server message and its correlation id when an action fails', async () => {
    const client = fakeClient();
    client.createPerson.mockResolvedValue({
      ok: false,
      status: 409,
      error: { error: 'username_taken', message: 'That username is taken. Choose another.', correlationId: 'corr-9' },
      message: 'That username is taken. Choose another.',
    });
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    await user.type(await screen.findByLabelText('Username of the new person'), 'member-one');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That username is taken. Choose another. (correlation corr-9)');
  });

  it('offers a retry when the list cannot be read', async () => {
    const client = fakeClient();
    client.listPeople.mockResolvedValueOnce({ ok: false, status: 0, error: null, message: 'Could not reach the server.' });
    const user = userEvent.setup();
    render(<PeoplePanel client={client} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('The list of people could not be loaded. Could not reach the server.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await row('member-one')).toBeInTheDocument();
  });
});

describe('PeoplePanel invitations and refused sign-ins', () => {
  const COMPANY_ADMIN: PersonSummary = { ...ADMIN, signIn: 'company', email: 'owner@example.test' };
  const person = (username: string, status: PersonSummary['status'], extra: Partial<PersonSummary> = {}): PersonSummary => ({
    ...MEMBER,
    username,
    status,
    signIn: 'company',
    email: `${username}@example.test`,
    oneTimeExpiresAt: null,
    ...extra,
  });
  const LABEL = 'Sign in with your company account';
  const NONE: RefusalSummary = { since: '2026-12-01T08:00:00.000Z', counts: [] };

  function companyClient(people: PersonSummary[], refusals: RefusalSummary = NONE) {
    const client = fakeClient(people, 'company');
    client.listPeople.mockResolvedValue(ok({ people, signIn: 'company' as const, companyLabel: LABEL, refusals }));
    return client;
  }

  it('offers the invitation only on invited company people the app manages', async () => {
    const people = [
      COMPANY_ADMIN,
      person('invited-one', 'invited'),
      person('active-one', 'active'),
      person('disabled-one', 'disabled'),
      person('password-one', 'invited', { signIn: 'password' }),
    ];
    render(<PeoplePanel client={companyClient(people)} />);
    await row('invited-one');
    expect(screen.getAllByRole('link', { name: /Send invitation/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Copy invitation/ })).toHaveLength(1);
    expect(within(await row('invited-one')).getByRole('link', { name: 'Send invitation to invited-one' })).toBeInTheDocument();
    for (const name of ['admin', 'active-one', 'disabled-one', 'password-one']) {
      const cells = within(await row(name));
      expect(cells.queryByRole('link', { name: /Send invitation/ }), name).not.toBeInTheDocument();
      expect(cells.queryByRole('button', { name: /Copy invitation/ }), name).not.toBeInTheDocument();
    }
  });

  it('builds the mailto from the address the page is open on and the provider button text', async () => {
    render(<PeoplePanel client={companyClient([COMPANY_ADMIN, person('jane.doe', 'invited')])} />);
    const link = await screen.findByRole('link', { name: 'Send invitation to jane.doe' });
    expect(link).toHaveClass('btn', 'btn-quiet', 'btn-sm');
    const href = link.getAttribute('href')!;
    expect(href.startsWith('mailto:jane.doe%40example.test?subject=')).toBe(true);
    const parts = new URLSearchParams(href.slice(href.indexOf('?') + 1).replace(/\+/g, '%2B'));
    expect(parts.get('subject')).toBe('Your access to the Digital Human Hybrid Team workspace');
    expect(parts.get('body')).toContain(window.location.origin);
    expect(parts.get('body')).toContain(`"${LABEL}"`);
  });

  it('copies the invitation and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    stubClipboard(writeText);
    render(<PeoplePanel client={companyClient([COMPANY_ADMIN, person('jane.doe', 'invited')])} />);
    await user.click(await screen.findByRole('button', { name: 'Copy invitation for jane.doe' }));
    const text = writeText.mock.calls[0][0] as string;
    expect(text.startsWith('Your access to the Digital Human Hybrid Team workspace\n\nHello,')).toBe(true);
    expect(text).toContain(`"${LABEL}"`);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('lets "Copied" go after a few seconds but keeps a failure until the next action', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('clipboard refused'));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      stubClipboard(writeText);
      render(<PeoplePanel client={companyClient([COMPANY_ADMIN, person('jane.doe', 'invited')])} />);
      const button = await screen.findByRole('button', { name: 'Copy invitation for jane.doe' });
      await user.click(button);
      expect(await screen.findByText('Copied')).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(4100);
      });
      expect(screen.queryByText('Copied')).not.toBeInTheDocument();
      await user.click(button);
      const failure = 'Could not copy: use Send invitation, or copy the text by hand.';
      expect(await screen.findByText(failure)).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      expect(screen.getByText(failure)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so, in the row, when the invitation cannot be copied, and names the other ways', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('clipboard refused'));
    const user = userEvent.setup();
    stubClipboard(writeText);
    render(<PeoplePanel client={companyClient([COMPANY_ADMIN, person('jane.doe', 'invited')])} />);
    await user.click(await screen.findByRole('button', { name: 'Copy invitation for jane.doe' }));
    expect(await within(await row('jane.doe')).findByText('Could not copy: use Send invitation, or copy the text by hand.')).toBeInTheDocument();
    expect(screen.queryByText('Copied')).not.toBeInTheDocument();
  });

  it('says no sign-in was refused when the count is empty', async () => {
    render(<PeoplePanel client={companyClient([COMPANY_ADMIN])} />);
    expect(await screen.findByText(/^Refused company sign-ins since .*: none\.$/)).toBeInTheDocument();
    expect(screen.queryByText(/Usually their company login/)).not.toBeInTheDocument();
  });

  it('lists each refusal in plain words, with the hint when someone was not on the list', async () => {
    const refusals = {
      since: '2026-12-01T08:00:00.000Z',
      counts: [
        { code: 'not_listed' as const, count: 3, lastAt: '2026-12-01T09:00:00.000Z' },
        { code: 'unverified_email' as const, count: 1, lastAt: '2026-12-01T09:30:00.000Z' },
      ],
    };
    render(<PeoplePanel client={companyClient([COMPANY_ADMIN], refusals)} />);
    expect(await screen.findByText(/^Not on the list: 3 \(last /)).toBeInTheDocument();
    expect(screen.getByText(/^E-mail not verified at the provider: 1 \(last /)).toBeInTheDocument();
    expect(screen.getByText(/Ask them which address it shows, add that address, and disable the old entry\./)).toBeInTheDocument();
    expect(screen.getByText(/starts again when the server restarts/)).toBeInTheDocument();
  });

  it('gives no hint when nobody was refused as not listed', async () => {
    const refusals = { since: '2026-12-01T08:00:00.000Z', counts: [{ code: 'disabled' as const, count: 2, lastAt: '2026-12-01T09:00:00.000Z' }] };
    render(<PeoplePanel client={companyClient([COMPANY_ADMIN], refusals)} />);
    expect(await screen.findByText(/^A disabled person tried to sign in: 2 \(last /)).toBeInTheDocument();
    expect(screen.queryByText(/Usually their company login/)).not.toBeInTheDocument();
  });

  it('shows no refusal line with password sign-in', async () => {
    render(<PeoplePanel client={fakeClient()} />);
    await row('member-one');
    expect(screen.queryByText(/Refused company sign-ins/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Send invitation/ })).not.toBeInTheDocument();
  });
});
