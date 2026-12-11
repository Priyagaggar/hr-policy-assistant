import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/admin-auth';

// Redirects visitors without an admin session away from the admin page.
// This is only a convenience check; the upload/delete API handlers verify the session themselves.
export async function proxy(req: NextRequest) {
  if (!(await isAdmin(req))) {
    return NextResponse.redirect(new URL('/admin/login', req.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: '/admin',
};
