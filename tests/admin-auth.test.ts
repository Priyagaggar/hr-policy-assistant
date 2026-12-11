import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { ADMIN_COOKIE, getAdminToken, isAdmin, safeEqual } from '@/lib/admin-auth';
import { POST as login } from '@/app/api/admin/login/route';

const originalPassword = process.env.ADMIN_PASSWORD;

beforeEach(() => {
  process.env.ADMIN_PASSWORD = 'correct-horse-battery';
});

afterEach(() => {
  if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = originalPassword;
});

const requestWithCookie = (cookie?: string) =>
  new NextRequest('http://localhost/api/upload', {
    headers: cookie ? { cookie: `${ADMIN_COOKIE}=${cookie}` } : {},
  });

describe('safeEqual', () => {
  it('compares strings', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('getAdminToken', () => {
  it('is null when ADMIN_PASSWORD is not set, so admin access fails closed', async () => {
    delete process.env.ADMIN_PASSWORD;
    expect(await getAdminToken()).toBeNull();
  });

  it('is a stable 64-character hex string that never contains the password', async () => {
    const token = await getAdminToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await getAdminToken()).toBe(token);
    expect(token).not.toContain('correct-horse-battery');
  });

  it('changes when the password changes, which logs everyone out', async () => {
    const before = await getAdminToken();
    process.env.ADMIN_PASSWORD = 'a-different-password';
    expect(await getAdminToken()).not.toBe(before);
  });
});

describe('isAdmin', () => {
  it('accepts the correct session cookie', async () => {
    expect(await isAdmin(requestWithCookie((await getAdminToken()) as string))).toBe(true);
  });

  it('rejects a missing, wrong or forged cookie', async () => {
    expect(await isAdmin(requestWithCookie())).toBe(false);
    expect(await isAdmin(requestWithCookie('deadbeef'))).toBe(false);
    expect(await isAdmin(requestWithCookie('correct-horse-battery'))).toBe(false);
  });

  it('rejects everyone when no password is configured, even an empty cookie', async () => {
    const token = (await getAdminToken()) as string;
    delete process.env.ADMIN_PASSWORD;
    expect(await isAdmin(requestWithCookie(token))).toBe(false);
    expect(await isAdmin(requestWithCookie(''))).toBe(false);
  });
});

describe('POST /api/admin/login', () => {
  const attempt = (body: unknown) =>
    login(
      new NextRequest('http://localhost/api/admin/login', {
        method: 'POST',
        body: typeof body === 'string' ? body : JSON.stringify(body),
      })
    );

  it('logs in with the right password and sets a locked-down cookie', async () => {
    const res = await attempt({ password: 'correct-horse-battery' });
    expect(res.status).toBe(200);
    const cookie = res.cookies.get(ADMIN_COOKIE);
    expect(cookie?.value).toBe(await getAdminToken());
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('strict');
    expect(cookie?.maxAge).toBe(8 * 60 * 60);
  });

  it('rejects a wrong password without setting a cookie', async () => {
    const res = await attempt({ password: 'wrong' });
    expect(res.status).toBe(401);
    expect(res.cookies.get(ADMIN_COOKIE)).toBeUndefined();
  });

  it('rejects a missing, non-text or unreadable password', async () => {
    expect((await attempt({})).status).toBe(401);
    expect((await attempt({ password: 12345 })).status).toBe(401);
    expect((await attempt('not json')).status).toBe(401);
  });

  it('refuses to log anyone in when ADMIN_PASSWORD is not configured', async () => {
    delete process.env.ADMIN_PASSWORD;
    const res = await attempt({ password: '' });
    expect(res.status).toBe(500);
    expect(res.cookies.get(ADMIN_COOKIE)).toBeUndefined();
  });
});
