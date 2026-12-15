import { describe, expect, it } from 'vitest';
import { invitationMail } from './invitation';

const INPUT = { to: 'jane.doe@example.com', appUrl: 'https://team.example.org', companyLabel: 'Sign in with your company account' };

describe('invitationMail', () => {
  it('says, in order, what to do', () => {
    const { subject, body } = invitationMail(INPUT);
    expect(subject).toBe('Your access to the Digital Human Hybrid Team workspace');
    const order = [
      'You have been added to the Digital Human Hybrid Team workspace.',
      'https://team.example.org',
      'company network (VPN)',
      '"Sign in with your company account"',
      'What should a regulatory due diligence check first?',
      'reply with the e-mail address your company login uses',
    ].map((part) => body.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('builds a mailto that decodes back to the address, the subject and the body', () => {
    const { subject, body, mailto } = invitationMail(INPUT);
    expect(mailto.startsWith('mailto:jane.doe%40example.com?subject=')).toBe(true);
    expect(mailto).not.toContain('+');
    expect(mailto).not.toMatch(/ |\n/);
    const [head, query] = mailto.split('?');
    expect(decodeURIComponent(head.slice('mailto:'.length))).toBe('jane.doe@example.com');
    const parts = Object.fromEntries(query.split('&').map((pair) => pair.split('=').map(decodeURIComponent) as [string, string]));
    expect(parts.subject).toBe(subject);
    expect(parts.body.replace(/\r\n/g, '\n')).toBe(body);
  });

  it('round-trips ?, &, %, + and a line break in the address and the label, with CRLF in the mailto body', () => {
    const to = 'a?b&c%d+e@example.com';
    const companyLabel = 'Sign in?&%+\nwith "x"';
    const { subject, body, mailto } = invitationMail({ to, appUrl: 'https://team.example.org', companyLabel });
    const at = mailto.indexOf('?');
    expect(decodeURIComponent(mailto.slice('mailto:'.length, at))).toBe(to);
    const parts = Object.fromEntries(
      mailto
        .slice(at + 1)
        .split('&')
        .map((pair) => {
          const eq = pair.indexOf('=');
          return [pair.slice(0, eq), decodeURIComponent(pair.slice(eq + 1))];
        }),
    );
    expect(parts.subject).toBe(subject);
    expect(parts.body).toBe(body.replace(/\n/g, '\r\n'));
    expect(parts.body.replace(/\r\n/g, '\n')).toBe(body);
    expect(body).toContain(`"${companyLabel}"`);
    expect(parts.body).toContain('"Sign in?&%+\r\nwith "x""');
  });
});
