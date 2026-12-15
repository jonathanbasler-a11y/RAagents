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

  it('ends with the notice line when there is one, and has none otherwise', () => {
    expect(invitationMail({ ...INPUT, notice: 'Practice copy: fictional material only.' }).body.trimEnd().endsWith('Practice copy: fictional material only.')).toBe(true);
    expect(invitationMail(INPUT).body).not.toContain('Practice copy');
    expect(invitationMail({ ...INPUT, notice: '  ' }).body.trimEnd()).toBe(invitationMail(INPUT).body.trimEnd());
  });

  it('builds a mailto that decodes back to the address, the subject and the body', () => {
    const { subject, body, mailto } = invitationMail({ ...INPUT, notice: 'a & b = c?' });
    expect(mailto.startsWith('mailto:jane.doe%40example.com?subject=')).toBe(true);
    expect(mailto).not.toContain('+');
    expect(mailto).not.toMatch(/ |\n/);
    const [head, query] = mailto.split('?');
    expect(decodeURIComponent(head.slice('mailto:'.length))).toBe('jane.doe@example.com');
    const parts = Object.fromEntries(query.split('&').map((pair) => pair.split('=').map(decodeURIComponent) as [string, string]));
    expect(parts.subject).toBe(subject);
    expect(parts.body.replace(/\r\n/g, '\n')).toBe(body);
  });
});
