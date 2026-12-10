import { getConnectedGoogleEmail, hasGoogleOAuthTokens, sendGoogleEmail } from './realIntegrations.js';

export type ResetEmailProvider = 'resend' | 'user_gmail' | 'owner_gmail';

export interface SendPasswordResetEmailParams {
  toEmail: string;
  displayName: string;
  code: string;
  expiresInMinutes: number;
  resetUrl: string;
  targetDataDir: string;
  ownerDataDir: string;
  isOwnerAccount: boolean;
  /** Only enabled for explicit owner-initiated admin sends or when HAVEN_ALLOW_OWNER_GMAIL_RESET=true */
  allowOwnerGmailFallback?: boolean;
}

export interface SendPasswordResetEmailResult {
  sent: boolean;
  provider?: ResetEmailProvider;
  error?: string;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeader(raw: string): string {
  return String(raw || '').replace(/[\r\n]+/g, ' ').trim();
}

export function buildPasswordResetLink(appBaseUrl: string, email: string, code: string): string {
  const cleanBase = (appBaseUrl || 'https://mikebrock03.github.io/haven/').trim().replace(/[?#].*$/, '');
  const hashParams = new URLSearchParams({
    reset_code: code,
    reset_email: email,
  });
  return `${cleanBase}#${hashParams.toString()}`;
}

export function hasGlobalResetEmailProvider(ownerDataDir: string): boolean {
  if ((process.env.RESEND_API_KEY || '').trim()) return true;
  if (process.env.HAVEN_ALLOW_OWNER_GMAIL_RESET === 'true') {
    return hasGoogleOAuthTokens(ownerDataDir);
  }
  return false;
}

export const HAVEN_PASSWORD_RESET_SUBJECT = 'Reset your Haven passcode';

function buildResetEmailContent(params: {
  displayName: string;
  code: string;
  expiresInMinutes: number;
  resetUrl: string;
}): { subject: string; text: string; html: string } {
  const safeName = sanitizeHeader(params.displayName) || 'there';
  const safeCode = sanitizeHeader(params.code);
  const mins = Math.max(1, Math.round(params.expiresInMinutes));
  // Never put the live reset code in Subject (avoids leaking into lock screens, previews, Sent lists, or LLM prompts)
  const subject = HAVEN_PASSWORD_RESET_SUBJECT;

  const text = [
    `Hi ${safeName},`,
    '',
    'We received a request to reset your Haven passcode.',
    '',
    `Your one-time reset code: ${safeCode}`,
    `This code expires in ${mins} minutes and can only be used once.`,
    '',
    'Reset in one tap:',
    params.resetUrl,
    '',
    'If you didn’t ask to reset your Haven passcode, you can safely ignore this email — your passcode has not changed.',
  ].join('\n');

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#F6F4EF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1C1917;">
    <div style="max-width:480px;margin:0 auto;background:#FFFFFF;border-radius:24px;padding:28px;border:1px solid rgba(0,0,0,0.07);">
      <div style="font-size:13px;font-weight:700;letter-spacing:0.04em;color:#146C4B;text-transform:uppercase;">Haven</div>
      <h1 style="margin:8px 0 12px;font-size:22px;line-height:1.25;color:#1C1917;">Reset your Haven passcode</h1>
      <p style="margin:0 0 18px;font-size:15px;line-height:1.55;color:#44403C;">
        Hi ${escapeHtml(safeName)}, enter the one-time code below in Haven or tap the button to pick a new passcode.
      </p>
      <div style="background:#F5F4F0;border:1px solid rgba(0,0,0,0.08);border-radius:16px;padding:18px;text-align:center;margin:0 0 20px;">
        <div style="font-size:12px;font-weight:600;color:#57534E;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">One-time reset code</div>
        <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;font-weight:700;letter-spacing:0.14em;color:#146C4B;">${escapeHtml(safeCode)}</div>
        <div style="font-size:12.5px;color:#57534E;margin-top:6px;">Expires in ${mins} minutes · single use</div>
      </div>
      <div style="text-align:center;margin:0 0 20px;">
        <a href="${escapeHtml(params.resetUrl)}" style="display:inline-block;background:#146C4B;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:600;padding:13px 26px;border-radius:999px;">
          Reset Haven Passcode
        </a>
      </div>
      <p style="margin:0;font-size:13px;line-height:1.5;color:#78716C;">
        Didn’t request this? You can safely ignore this email — your passcode hasn’t changed.
      </p>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

async function sendViaResend(params: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: params.from,
      to: [params.to],
      subject: params.subject,
      text: params.text,
      html: params.html,
    }),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Resend API error (${res.status}): ${errBody.slice(0, 140)}`);
  }
}

export async function sendPasswordResetEmail(
  params: SendPasswordResetEmailParams
): Promise<SendPasswordResetEmailResult> {
  const cleanTo = sanitizeHeader(params.toEmail).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanTo)) {
    return { sent: false, error: 'Account does not have a valid email address.' };
  }

  const content = buildResetEmailContent({
    displayName: params.displayName,
    code: params.code,
    expiresInMinutes: params.expiresInMinutes,
    resetUrl: params.resetUrl,
  });

  const errors: string[] = [];

  // 1. Primary: Dedicated transactional email via Resend API when configured
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    const from = sanitizeHeader(process.env.HAVEN_EMAIL_FROM || 'Haven <onboarding@resend.dev>');
    try {
      await sendViaResend({
        apiKey: resendKey,
        from,
        to: cleanTo,
        subject: content.subject,
        text: content.text,
        html: content.html,
      });
      return { sent: true, provider: 'resend' };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  // 2. Self-delivery: If the target user's OWN workspace has Google OAuth connected for this email,
  //    deliver directly to their own Inbox with zero cross-user visibility.
  if (hasGoogleOAuthTokens(params.targetDataDir)) {
    const connectedEmail = (getConnectedGoogleEmail(params.targetDataDir) || '').trim().toLowerCase();
    if (!connectedEmail || connectedEmail === cleanTo) {
      try {
        await sendGoogleEmail(
          {
            to: cleanTo,
            subject: content.subject,
            body: content.text,
          },
          params.targetDataDir
        );
        return { sent: true, provider: 'user_gmail' };
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  }

  // 3. Opt-in / owner-initiated fallback: deliver via host owner's connected Gmail ONLY when explicitly allowed
  const ownerGmailAllowed =
    Boolean(params.allowOwnerGmailFallback) || process.env.HAVEN_ALLOW_OWNER_GMAIL_RESET === 'true';
  if (!params.isOwnerAccount && ownerGmailAllowed && hasGoogleOAuthTokens(params.ownerDataDir)) {
    try {
      await sendGoogleEmail(
        {
          to: cleanTo,
          subject: content.subject,
          body: content.text,
        },
        params.ownerDataDir
      );
      return { sent: true, provider: 'owner_gmail' };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    sent: false,
    error: errors[0] || 'No outbound email provider is configured on this Haven server.',
  };
}
