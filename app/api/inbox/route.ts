import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { auth, currentUser } from '@clerk/nextjs/server';
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { getDb } from '../../../lib/db';
import { emails, priorityRules } from '../../../lib/schema';
import { getValidGmailToken } from '../../../lib/gmail-token';

// Gmail fetch + Claude classification can exceed the default serverless window
export const maxDuration = 60;

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });

type EmailRow = typeof emails.$inferSelect;
type RulesRow = typeof priorityRules.$inferSelect;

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
    snoozedUntil: row.snoozedUntil || null,
  };
}

// Keep the snake_case shape the frontend has always received for rules
function mapRules(row: RulesRow | undefined) {
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.userId,
    important_senders: row.importantSenders || [],
    important_domains: row.importantDomains || [],
    important_keywords: row.importantKeywords || [],
    unimportant_senders: row.unimportantSenders || [],
    updated_at: row.updatedAt,
  };
}

function visibleEmailsWhere(userId: string, now: Date) {
  return and(
    eq(emails.userId, userId),
    or(isNull(emails.snoozedUntil), lte(emails.snoozedUntil, now))
  );
}

// Build Gmail search query for last 30 days
function buildGmailQuery() {
  const d = new Date();
  d.setDate(d.getDate() - 30);
  const yyyy = d.getFullYear();
  const mm = d.getMonth() + 1;
  const dd = d.getDate();
  return `in:inbox after:${yyyy}/${mm}/${dd}`;
}

async function fetchGmailEmails(accessToken: string, pageToken?: string) {
  const params = new URLSearchParams({ maxResults: '50', q: buildGmailQuery() });
  if (pageToken) params.set('pageToken', pageToken);
  const listRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!listRes.ok) {
    const body = await listRes.text();
    if (listRes.status === 401) throw new Error('AUTH_EXPIRED');
    throw new Error(`Gmail list error ${listRes.status}: ${body}`);
  }
  const listData = await listRes.json();
  const messages = listData.messages || [];

  const fetched = await Promise.all(messages.map(async (msg: { id: string; threadId: string }) => {
    const detailRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!detailRes.ok) return null;
    const detail = await detailRes.json();
    const headers = detail.payload?.headers || [];
    const get = (name: string) => headers.find((h: { name: string; value: string }) => h.name === name)?.value || '';
    return {
      id: msg.id, provider: 'gmail', from: get('From'), subject: get('Subject'),
      date: get('Date'), snippet: detail.snippet || '',
      isRead: !detail.labelIds?.includes('UNREAD'), threadId: detail.threadId,
    };
  }));

  return { emails: fetched.filter(Boolean), nextPageToken: listData.nextPageToken || null };
}

async function prioritizeEmails(emailItems: object[], rules: {
  importantSenders?: string[]; importantDomains?: string[];
  importantKeywords?: string[]; unimportantSenders?: string[];
}) {
  if (!emailItems.length) return [];
  const rulesText = [
    rules.importantSenders?.length ? `Important senders (mark HIGH): ${rules.importantSenders.join(', ')}` : '',
    rules.importantDomains?.length ? `Important domains (mark HIGH): ${rules.importantDomains.join(', ')}` : '',
    rules.importantKeywords?.length ? `Important keywords in subject (mark HIGH): ${rules.importantKeywords.join(', ')}` : '',
    rules.unimportantSenders?.length ? `Ignore senders (mark LOW): ${rules.unimportantSenders.join(', ')}` : '',
  ].filter(Boolean).join('\n');

  const emailList = emailItems.map((e: { from?: string; subject?: string; snippet?: string }, i) =>
    `${i + 1}. From: ${e.from} | Subject: ${e.subject} | Preview: ${e.snippet?.substring(0, 100)}`
  ).join('\n');

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-5', max_tokens: 3000,
    messages: [{ role: 'user', content: `Classify each email into exactly one priority: HIGH, MEDIUM, LOW, or MARKETING.

HIGH: Direct personal messages, client/customer emails, action required, financial (invoices, payments, contracts), legal, job offers, urgent matters
MEDIUM: Team updates, project follow-ups, newsletters from known contacts, replies in ongoing conversations, GitHub/Vercel notifications about your projects
LOW: Automated system alerts, order confirmations, receipts, low-relevance notifications
MARKETING: Newsletters, promotional emails, product marketing, sales outreach, event invitations from companies, subscription digests, social media notifications (Instagram, Twitter, etc.), mass email campaigns

${rulesText ? `User rules (override the above):\n${rulesText}\n` : ''}
CALENDAR RULE (always applies, cannot be overridden): Any email whose subject starts with "Invitation:", "Accepted:", "Tentative:", "Declined:", "Canceled:", or "Updated invitation:" must be classified as LOW.

Return ONLY a JSON array. No explanation. No markdown. Example: [{"index":1,"priority":"HIGH","reason":"Direct client request"}]

Emails:
${emailList}` }],
  });

  try {
    const text = response.content[0].type === 'text' ? response.content[0].text : '';
    const priorities: { index: number; priority: string; reason: string }[] = JSON.parse(text.replace(/```json|```/g, '').trim());
    return emailItems.map((e, i) => {
      const p = priorities.find(x => x.index === i + 1);
      return { ...e, priority: p?.priority || 'MEDIUM', reason: p?.reason || '' };
    });
  } catch {
    return emailItems.map(e => ({ ...e, priority: 'MEDIUM', reason: '' }));
  }
}

// GET - load from DB (instant)
export async function GET(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const url = new URL(request.url);
  const limit = parseInt(url.searchParams.get('limit') || '200');

  try {
    const db = getDb();
    const now = new Date();
    const rows = await db.select().from(emails)
      .where(visibleEmailsWhere(userId, now))
      .orderBy(desc(emails.date)).limit(limit);

    const rulesRow = (await db.select().from(priorityRules)
      .where(eq(priorityRules.userId, userId)).limit(1))[0];

    return NextResponse.json({ emails: rows.map(mapDbEmail), rules: mapRules(rulesRow), fromCache: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// POST - sync from Gmail
export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const db = getDb();
  const { pageToken, rules = {}, forceRefresh = false } = await request.json();

  // Cache check (5 min) — skip on forceRefresh or pagination
  if (!forceRefresh && !pageToken) {
    const cached = (await db.select({ fetchedAt: emails.fetchedAt }).from(emails)
      .where(eq(emails.userId, userId))
      .orderBy(desc(emails.fetchedAt)).limit(1))[0];
    if (cached?.fetchedAt) {
      const age = Date.now() - cached.fetchedAt.getTime();
      if (age < 5 * 60 * 1000) {
        const now = new Date();
        const rows = await db.select().from(emails)
          .where(visibleEmailsWhere(userId, now))
          .orderBy(desc(emails.date)).limit(200);
        return NextResponse.json({ emails: rows.map(mapDbEmail), nextPageToken: null, fromCache: true });
      }
    }
  }

  // Get Gmail token server-side from Clerk — never accepted from client
  let accessToken: string;
  try {
    accessToken = await getValidGmailToken(userId);
  } catch (e) {
    const msg = String(e);
    if (msg.includes('NO_GMAIL_TOKEN')) {
      return NextResponse.json({ error: 'SESSION_EXPIRED', emails: [] }, { status: 401 });
    }
    return NextResponse.json({ error: msg, emails: [] }, { status: 500 });
  }

  // Get the user's account email for tagging
  const clerkUser = await currentUser();
  const accountEmail = clerkUser?.primaryEmailAddress?.emailAddress
    || clerkUser?.emailAddresses?.[0]?.emailAddress || '';

  let allEmails: object[] = [];
  let nextPageToken = null;

  try {
    const result = await fetchGmailEmails(accessToken, pageToken);
    allEmails = result.emails.map((e: object) => ({ ...e, accountEmail }));
    nextPageToken = result.nextPageToken;
  } catch (e) {
    const msg = String(e);
    if (msg.includes('AUTH_EXPIRED')) {
      // Fetch a fresh token from Clerk (it refreshes internally) and retry once
      try {
        const newToken = await getValidGmailToken(userId);
        const result = await fetchGmailEmails(newToken, pageToken);
        allEmails = result.emails.map((e: object) => ({ ...e, accountEmail }));
        nextPageToken = result.nextPageToken;
      } catch {
        return NextResponse.json({ error: 'SESSION_EXPIRED', emails: [] }, { status: 401 });
      }
    } else {
      return NextResponse.json({ error: msg, emails: [] }, { status: 500 });
    }
  }

  allEmails.sort((a: { date?: string }, b: { date?: string }) =>
    new Date(b.date || '').getTime() - new Date(a.date || '').getTime()
  );

  let activeRules = rules;
  if (!Object.values(rules).some((v: unknown) => Array.isArray(v) && v.length)) {
    const dbRules = (await db.select().from(priorityRules)
      .where(eq(priorityRules.userId, userId)).limit(1))[0];
    if (dbRules) activeRules = {
      importantSenders: dbRules.importantSenders || [],
      importantDomains: dbRules.importantDomains || [],
      importantKeywords: dbRules.importantKeywords || [],
      unimportantSenders: dbRules.unimportantSenders || [],
    };
  }

  // Hard-enforce LOW for calendar notification emails before AI sees them
  const CALENDAR_PREFIXES = /^(Invitation|Accepted|Tentative|Declined|Canceled|Updated invitation):/i;
  const calendarIds = new Set(
    allEmails.filter((e: { subject?: string }) => CALENDAR_PREFIXES.test(e.subject || '')).map((e: { id?: string }) => e.id)
  );
  const prioritized = (await prioritizeEmails(allEmails, activeRules)).map((e: { id?: string; priority?: string; reason?: string }) => {
    if (calendarIds.has(e.id)) return { ...e, priority: 'LOW', reason: 'Calendar notification' };
    return e;
  });

  // Fetch existing is_read states so we don't overwrite user's read/unread choices during sync
  const emailIds = (prioritized as { id?: string }[]).map((e) => e.id).filter(Boolean) as string[];
  const existingEmails = emailIds.length
    ? await db.select({ id: emails.id, isRead: emails.isRead }).from(emails)
        .where(and(eq(emails.userId, userId), inArray(emails.id, emailIds)))
    : [];
  const existingReadState = new Map(existingEmails.map((e) => [e.id, e.isRead]));

  const toUpsert = prioritized.map((e: {
    id?: string; provider?: string; from?: string; accountEmail?: string;
    subject?: string; date?: string; snippet?: string; isRead?: boolean;
    threadId?: string; priority?: string; reason?: string;
  }) => ({
    id: e.id!, userId, provider: e.provider || 'gmail',
    accountEmail: e.accountEmail, fromAddress: e.from, subject: e.subject,
    date: e.date ? new Date(e.date) : null,
    snippet: e.snippet,
    // Preserve DB read state for existing emails — prevents sync from flipping emails back to unread
    isRead: existingReadState.has(e.id!) ? existingReadState.get(e.id!) : (e.isRead ?? false),
    threadId: e.threadId,
    priority: e.priority === 'MARKETING' ? 'LOW' : (e.priority || 'MEDIUM'),
    priorityReason: e.reason,
    isMarketing: e.priority === 'MARKETING',
    fetchedAt: new Date(),
  }));

  if (toUpsert.length > 0) {
    await db.insert(emails).values(toUpsert).onConflictDoUpdate({
      target: [emails.id, emails.userId],
      set: {
        provider: sql`excluded.provider`,
        accountEmail: sql`excluded.account_email`,
        fromAddress: sql`excluded.from_address`,
        subject: sql`excluded.subject`,
        date: sql`excluded.date`,
        snippet: sql`excluded.snippet`,
        isRead: sql`excluded.is_read`,
        threadId: sql`excluded.thread_id`,
        priority: sql`excluded.priority`,
        priorityReason: sql`excluded.priority_reason`,
        isMarketing: sql`excluded.is_marketing`,
        fetchedAt: sql`excluded.fetched_at`,
        updatedAt: sql`now()`,
      },
    });
  }

  // Read back from DB so response includes all fields (isComplete, snoozedUntil, etc.)
  const now = new Date();
  const freshEmails = await db.select().from(emails)
    .where(visibleEmailsWhere(userId, now))
    .orderBy(desc(emails.date)).limit(200);

  return NextResponse.json({ emails: freshEmails.map(mapDbEmail), nextPageToken });
}
