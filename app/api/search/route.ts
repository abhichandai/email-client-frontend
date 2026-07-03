import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, desc, eq, ilike, or } from 'drizzle-orm';
import { getDb } from '../../../lib/db';
import { emails } from '../../../lib/schema';
import { getValidGmailToken } from '../../../lib/gmail-token';

// Live Gmail search fallback adds latency on top of the DB query
export const maxDuration = 60;

type EmailRow = typeof emails.$inferSelect;

function mapDbEmail(row: EmailRow) {
  return {
    id: row.id, provider: row.provider || 'gmail',
    from: row.fromAddress, subject: row.subject, date: row.date,
    snippet: row.snippet, isRead: row.isRead, threadId: row.threadId,
    accountEmail: row.accountEmail, priority: row.priority || 'MEDIUM',
    priorityReason: row.priorityReason, priority_override: row.priorityOverride,
    body: row.body, bodyHtml: row.bodyHtml,
    isComplete: row.isComplete || false,
    isMarketing: row.isMarketing || false,
  };
}

export async function POST(req: NextRequest) {
  try {
    const { query } = await req.json();
    if (!query || query.trim().length < 2) {
      return NextResponse.json({ emails: [] });
    }

    const q = query.trim();

    // Auth check
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    // --- DB search (cached emails) ---
    const db = getDb();
    const pattern = `%${q}%`;
    const dbResults = await db.select().from(emails)
      .where(and(
        eq(emails.userId, userId),
        or(
          ilike(emails.fromAddress, pattern),
          ilike(emails.subject, pattern),
          ilike(emails.snippet, pattern),
        ),
      ))
      .orderBy(desc(emails.date))
      .limit(50);

    const cachedEmails = dbResults.map(mapDbEmail);

    // --- Gmail search fallback for results not in cache ---
    let gmailEmails: Record<string, unknown>[] = [];
    try {
      const accessToken = await getValidGmailToken(userId);
      const gmailQuery = encodeURIComponent(q);
      const gmailRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=20&q=${gmailQuery}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (gmailRes.ok) {
        const gmailData = await gmailRes.json();
        const messages: { id: string; threadId: string }[] = gmailData.messages || [];

        // Only fetch details for IDs not already in DB results
        const cachedIds = new Set(cachedEmails.map(e => e.id));
        const newMessages = messages.filter(m => !cachedIds.has(m.id));

        if (newMessages.length > 0) {
          const details = await Promise.all(
            newMessages.slice(0, 10).map(async (msg) => {
              const res = await fetch(
                `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
                { headers: { Authorization: `Bearer ${accessToken}` } }
              );
              if (!res.ok) return null;
              const detail = await res.json();
              const headers = detail.payload?.headers || [];
              const get = (name: string) => headers.find((h: { name: string; value: string }) => h.name === name)?.value || '';
              return {
                id: msg.id, provider: 'gmail' as const,
                from: get('From'), subject: get('Subject'), date: get('Date'),
                snippet: detail.snippet || '', isRead: !detail.labelIds?.includes('UNREAD'),
                threadId: detail.threadId, accountEmail: '',
                priority: 'MEDIUM' as const, isComplete: false, isMarketing: false,
              };
            })
          );
          gmailEmails = details.filter((d): d is NonNullable<typeof d> => d !== null);
        }
      }
    } catch {
      // Gmail search is best-effort — cached results still returned
    }

    const allResults = [...cachedEmails, ...gmailEmails];
    // Deduplicate by id
    const seen = new Set<string>();
    const deduped = allResults.filter(e => {
      const id = e.id as string;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });

    return NextResponse.json({ emails: deduped, total: deduped.length });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
