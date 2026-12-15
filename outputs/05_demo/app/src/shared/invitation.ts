// The e-mail an admin sends to a person added on the People page with their company e-mail address. The app sends no
// mail itself: the page offers this text as a mailto: link and as text to copy. Pure, so it is tested without a browser,
// and it holds no host: the page passes the address it is open on.

export interface InvitationMail {
  subject: string;
  /** Plain text, with line breaks. */
  body: string;
  /** A mailto: link; the address, subject and body are percent-encoded (spaces as %20, never '+'). */
  mailto: string;
}

export function invitationMail({
  to,
  appUrl,
  companyLabel,
  notice,
}: {
  to: string;
  appUrl: string;
  companyLabel: string;
  notice?: string;
}): InvitationMail {
  const subject = 'Your access to the Digital Human Hybrid Team workspace';
  const lines = [
    'Hello,',
    '',
    'You have been added to the Digital Human Hybrid Team workspace.',
    '',
    `1. Open ${appUrl} on the company network (VPN).`,
    `2. Click "${companyLabel}".`,
    '3. Try one question in the team chat, for example: "What should a regulatory due diligence check first?"',
    '',
    'If the page says your account is not on the list, reply with the e-mail address your company login uses, and I will add it.',
  ];
  if (notice !== undefined && notice.trim() !== '') lines.push('', notice.trim());
  const body = lines.join('\n');
  const mailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return { subject, body, mailto };
}
