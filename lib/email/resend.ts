import 'server-only';

const DEFAULT_RESEND_ENDPOINT = 'https://api.resend.com/emails';

function resendEndpoint(): string {
  // Optional override for staging/tests/mock servers; defaults to the real API.
  const base = (process.env.RESEND_API_BASE_URL ?? '').trim();
  if (!base) return DEFAULT_RESEND_ENDPOINT;
  return `${base.replace(/\/$/, '')}/emails`;
}

export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL);
}

export function getResendFrom(): string {
  return process.env.RESEND_FROM_EMAIL ?? '';
}

export async function sendResendEmail({
  to,
  subject,
  html,
  text
}: {
  to: string;
  subject: string;
  html: string;
  text?: string;
}): Promise<{ id: string }> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) {
    throw new Error('Resend is not configured: set RESEND_API_KEY and RESEND_FROM_EMAIL.');
  }

  const endpoint = resendEndpoint();
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ from, to: [to], subject, html, ...(text ? { text } : {}) })
    });
  } catch (err) {
    const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
    const causeText = cause ? ` [${cause.code ?? ''}: ${cause.message ?? ''}]` : '';
    throw new Error(
      `Resend request to ${endpoint} failed: ${err instanceof Error ? err.message : String(err)}${causeText}`,
      { cause: err instanceof Error ? err : undefined }
    );
  }

  const payload = (await response.json().catch(() => ({}))) as {
    id?: string;
    message?: string;
    name?: string;
  };

  if (!response.ok || !payload.id) {
    throw new Error(
      `Resend API ${response.status}: ${payload.message ?? payload.name ?? 'unknown error'}`
    );
  }
  return { id: payload.id };
}
