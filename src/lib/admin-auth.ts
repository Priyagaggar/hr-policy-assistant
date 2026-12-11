import { NextRequest } from 'next/server';

export const ADMIN_COOKIE = 'admin_session';

// Constant-time string comparison so response timing doesn't leak how many characters matched.
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// The session cookie value is an HMAC derived from ADMIN_PASSWORD, so the password itself
// is never stored in the browser, and changing ADMIN_PASSWORD logs every admin out.
// Returns null when ADMIN_PASSWORD is not set, so admin access fails closed.
export async function getAdminToken(): Promise<string | null> {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return null;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode('hr-admin-session'));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function isAdmin(req: NextRequest): Promise<boolean> {
  const token = await getAdminToken();
  const cookie = req.cookies.get(ADMIN_COOKIE)?.value;
  if (!token || !cookie) return false;
  return safeEqual(cookie, token);
}
