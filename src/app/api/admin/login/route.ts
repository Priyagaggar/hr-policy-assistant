import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_COOKIE, getAdminToken, safeEqual } from '@/lib/admin-auth';

export async function POST(req: NextRequest) {
  const token = await getAdminToken();
  if (!token) {
    return NextResponse.json(
      { error: 'ADMIN_PASSWORD is not configured on the server.' },
      { status: 500 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const password = typeof body.password === 'string' ? body.password : '';

  if (!safeEqual(password, process.env.ADMIN_PASSWORD as string)) {
    return NextResponse.json({ error: 'Incorrect password' }, { status: 401 });
  }

  const response = NextResponse.json({ success: true });
  response.cookies.set(ADMIN_COOKIE, token, {
    httpOnly: true, // not readable by JavaScript in the browser
    secure: process.env.NODE_ENV === 'production', // HTTPS only on the live site
    sameSite: 'strict', // not sent on requests coming from other websites
    path: '/',
    maxAge: 60 * 60 * 8, // 8 hours
  });
  return response;
}
