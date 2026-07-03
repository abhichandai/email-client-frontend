import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../../../../lib/db';
import { emails } from '../../../../lib/schema';
import { getValidGmailToken } from '../../../../lib/gmail-token';

// Full-message fetch from Gmail can be slow for large emails
export const maxDuration = 60;

// Recursively extract plain text and HTML from Gmail payload parts
function extractBody(payload: Record<string, unknown>): { plain: string; html: string } {
  let plain = '';
  let html = '';

  const decodeBase64 = (data: string) => {
    try {
      return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8');
    } catch { return ''; }
  };

  const mimeType = payload.mimeType as string || '';
  const body = payload.body as Record<string, unknown> | null;
  const parts = payload.parts as Record<string, unknown>[] | null;

  if (mimeType === 'text/plain' && body?.data) {
    plain = decodeBase64(body.data as string);
  } else if (mimeType === 'text/html' && body?.data) {
    html = decodeBase64(body.data as string);
  } else if (parts) {
    for (const part of parts) {
      const sub = extractBody(part as Record<string, unknown>);
      if (sub.plain) plain = plain || sub.plain;
      if (sub.html) html = html || sub.html;
    }
  }

  return { plain, html };
}

export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { emailId } = await request.json();
  if (!emailId) return NextResponse.json({ error: 'Missing emailId' }, { status: 400 });

  // 1. Check if body is already cached in DB
  const db = getDb();
  const cached = (await db.select({ body: emails.body, bodyHtml: emails.bodyHtml })
    .from(emails)
    .where(and(eq(emails.id, emailId), eq(emails.userId, userId)))
    .limit(1))[0];

  if (cached?.body) {
    return NextResponse.json({ body: cached.body, bodyHtml: cached.bodyHtml || '' });
  }

  // 2. Get token server-side and fetch from Gmail
  let accessToken: string;
  try {
    accessToken = await getValidGmailToken(userId);
  } catch {
    return NextResponse.json({ error: 'Gmail token unavailable' }, { status: 401 });
  }

  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${emailId}?format=full`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );

  if (!res.ok) {
    return NextResponse.json({ error: `Gmail error ${res.status}` }, { status: 502 });
  }

  const msg = await res.json();
  const { plain, html } = extractBody(msg.payload || {});
  const body = plain || html || '';

  // 3. Cache in DB
  if (body) {
    await db.update(emails)
      .set({ body: plain || null, bodyHtml: html || null })
      .where(and(eq(emails.id, emailId), eq(emails.userId, userId)));
  }

  return NextResponse.json({ body: plain || '', bodyHtml: html || '' });
}
