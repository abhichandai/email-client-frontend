import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { getDb } from '../../../lib/db';
import { emails } from '../../../lib/schema';
import { getValidGmailToken } from '../../../lib/gmail-token';

// Fetches up to 100 messages from Gmail in one sync
export const maxDuration = 60;

const CACHE_MINUTES = 1;

type EmailRow = typeof emails.$inferSelect;

function mapDbEmail(e: EmailRow) {
  return {
    id: e.id,
    provider: e.provider,
    from: e.fromAddress,
    subject: e.subject,
    date: e.date,
    snippet: e.snippet,
    isRead: e.isRead,
    threadId: e.threadId,
    priority: e.priority,
    priorityReason: e.priorityReason,
    priorityOverride: e.priorityOverride,
    isComplete: e.isComplete,
    isMarketing: e.isMarketing,
    isSent: true,
  };
}

export async function POST(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const db = getDb();
    const body = await req.json().catch(() => ({}));
    const forceRefresh = body.forceRefresh === true;

    // --- Serve from cache if fresh ---
    if (!forceRefresh) {
      const cutoff = new Date(Date.now() - CACHE_MINUTES * 60 * 1000);
      const cached = await db.select().from(emails)
        .where(and(
          eq(emails.userId, userId),
          eq(emails.isSent, true),
          gte(emails.fetchedAt, cutoff),
        ))
        .orderBy(desc(emails.date))
        .limit(100);

      if (cached.length > 0) {
        return NextResponse.json({ emails: cached.map(mapDbEmail), fromCache: true });
      }
    }

    // --- Fetch from Gmail ---
    let accessToken: string;
    try {
      accessToken = await getValidGmailToken(userId);
    } catch {
      return NextResponse.json({ error: 'SESSION_EXPIRED' }, { status: 401 });
    }

    const d = new Date();
    d.setDate(d.getDate() - 30);
    const query = `in:sent after:${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;

    const listRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${new URLSearchParams({ maxResults: '100', q: query })}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!listRes.ok) {
      if (listRes.status === 401) return NextResponse.json({ error: 'SESSION_EXPIRED' }, { status: 401 });
      return NextResponse.json({ error: 'Gmail error' }, { status: 500 });
    }

    const listData = await listRes.json();
    const messages = listData.messages || [];
    if (messages.length === 0) return NextResponse.json({ emails: [] });

    const fetchedAt = new Date();

    const sentEmails = (await Promise.all(messages.map(async (msg: { id: string; threadId: string }) => {
      const detailRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!detailRes.ok) return null;
      const detail = await detailRes.json();
      const headers = detail.payload?.headers || [];
      const get = (name: string) => headers.find((h: { name: string; value: string }) => h.name === name)?.value || '';
      return {
        id: msg.id,
        userId,
        provider: 'gmail',
        accountEmail: '',
        fromAddress: get('From'),
        subject: get('Subject'),
        date: get('Date') ? new Date(get('Date')) : null,
        snippet: detail.snippet || '',
        isRead: true,
        threadId: detail.threadId,
        priority: 'MEDIUM',
        isSent: true,
        isComplete: false,
        isMarketing: false,
        fetchedAt,
      };
    }))).filter(Boolean) as (typeof emails.$inferInsert)[];

    // Upsert to DB
    if (sentEmails.length > 0) {
      await db.insert(emails).values(sentEmails).onConflictDoUpdate({
        target: [emails.id, emails.userId],
        set: {
          fromAddress: sql`excluded.from_address`,
          subject: sql`excluded.subject`,
          date: sql`excluded.date`,
          snippet: sql`excluded.snippet`,
          isRead: sql`excluded.is_read`,
          threadId: sql`excluded.thread_id`,
          isSent: sql`excluded.is_sent`,
          fetchedAt: sql`excluded.fetched_at`,
          updatedAt: sql`now()`,
        },
      });
    }

    // Map the freshly fetched rows to the response shape
    const responseEmails = sentEmails.map((e) => ({
      id: e.id,
      provider: e.provider,
      from: e.fromAddress,
      subject: e.subject,
      date: e.date,
      snippet: e.snippet,
      isRead: e.isRead,
      threadId: e.threadId,
      priority: e.priority,
      priorityReason: null,
      priorityOverride: null,
      isComplete: e.isComplete,
      isMarketing: e.isMarketing,
      isSent: true,
    }));

    return NextResponse.json({ emails: responseEmails, fromCache: false });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
