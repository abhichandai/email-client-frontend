import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { auth } from '@clerk/nextjs/server';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '../../../lib/db';
import { emails, priorityRules, userPreferences } from '../../../lib/schema';
import { getValidGmailToken } from '../../../lib/gmail-token';
import { syncGoogleContacts } from '../../../lib/contacts-sync';

// Allow up to 60s — onboarding fetches + Claude classification takes ~15-20s
export const maxDuration = 60;

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });

async function fetchEmailsForOnboarding(accessToken: string) {
  const params = new URLSearchParams({ maxResults: '50', q: 'in:inbox -in:trash -in:spam' });
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!listRes.ok) throw new Error(`Gmail error ${listRes.status}`);
  const listData = await listRes.json();
  const messages: { id: string; threadId: string }[] = listData.messages || [];

  const batchSize = 20;
  const results = [];
  for (let i = 0; i < messages.length; i += batchSize) {
    const batch = messages.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (msg) => {
        const res = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (!res.ok) return null;
        const detail = await res.json();
        const headers = detail.payload?.headers || [];
        const get = (name: string) =>
          headers.find((h: { name: string; value: string }) => h.name === name)?.value || '';
        return {
          id: msg.id, from: get('From'), subject: get('Subject'),
          date: get('Date'), snippet: detail.snippet || '',
          isRead: !detail.labelIds?.includes('UNREAD'), threadId: detail.threadId,
        };
      })
    );
    results.push(...batchResults.filter(Boolean));
  }
  return results;
}

async function classifyEmails(emailItems: { from?: string; subject?: string; snippet?: string }[]) {
  if (!emailItems.length) return [];
  const emailList = emailItems
    .map((e, i) => `${i + 1}. From: ${e.from} | Subject: ${e.subject} | Preview: ${e.snippet?.substring(0, 120)}`)
    .join('\n');

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 4000,
    messages: [{
      role: 'user',
      content: `You are helping a user set up their AI email client for the first time. Classify each email.

PRIORITY (HIGH): Direct personal messages by name, client/customer emails, action required, financial (invoices, payments, contracts), legal, job offers, time-sensitive matters
IMPORTANT (MEDIUM): Team updates, ongoing project conversations, newsletters from real people, GitHub/service notifications for their own projects
LOW: Automated alerts, order confirmations, receipts, account notifications
MARKETING: Newsletters, promotional emails, product marketing, sales outreach, social media digests, mass company emails

Key signal: If the email addresses this person directly and personally, lean HIGH. If it's a mass send, lean MARKETING.

Return ONLY a JSON array. No explanation. No markdown.
Format: [{"index":1,"priority":"HIGH","reason":"Client asking about deliverable"}]

Emails:
${emailList}`,
    }],
  });

  try {
    const text = response.content[0].type === 'text' ? response.content[0].text : '[]';
    const priorities: { index: number; priority: string; reason: string }[] = JSON.parse(
      text.replace(/```json|```/g, '').trim()
    );
    return emailItems.map((e, i) => {
      const p = priorities.find((x) => x.index === i + 1);
      return { ...e, priority: p?.priority || 'MEDIUM', reason: p?.reason || '' };
    });
  } catch {
    return emailItems.map((e) => ({ ...e, priority: 'MEDIUM', reason: '' }));
  }
}

export async function GET(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    // Lightweight status check — used by the home page to redirect new users
    // without triggering the full fetch + classify pass below.
    if (new URL(req.url).searchParams.get('check')) {
      const db = getDb();
      const prefs = (await db.select({ onboardedAt: userPreferences.onboardedAt })
        .from(userPreferences)
        .where(eq(userPreferences.userId, userId))
        .limit(1))[0];
      return NextResponse.json({ onboarded: !!prefs?.onboardedAt });
    }

    const accessToken = await getValidGmailToken(userId);
    const fetched = await fetchEmailsForOnboarding(accessToken);
    const classified = await classifyEmails(fetched.filter((e): e is NonNullable<typeof e> => e !== null));
    return NextResponse.json({ emails: classified });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { emails: submitted } = await req.json();

    const db = getDb();

    const toUpsert = (submitted || []).map((e: {
      id: string; from: string; subject: string; date: string;
      snippet: string; isRead: boolean; threadId: string; priority: string; reason: string;
    }) => ({
      id: e.id, userId, provider: 'gmail',
      fromAddress: e.from, subject: e.subject,
      date: e.date ? new Date(e.date) : null,
      snippet: e.snippet, isRead: e.isRead, threadId: e.threadId,
      priority: e.priority === 'MARKETING' ? 'LOW' : (e.priority || 'MEDIUM'),
      priorityReason: e.reason,
      isMarketing: e.priority === 'MARKETING',
      fetchedAt: new Date(),
    }));

    if (toUpsert.length > 0) {
      await db.insert(emails).values(toUpsert).onConflictDoUpdate({
        target: [emails.id, emails.userId],
        set: {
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

    // Seed initial priority rules from HIGH emails
    const highEmails = (submitted || []).filter((e: { priority: string }) => e.priority === 'HIGH');
    const importantSenders: string[] = [];
    const importantDomains: string[] = [];
    const publicDomains = ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com'];

    for (const e of highEmails) {
      const raw: string = e.from || '';
      const emailMatch = raw.match(/<(.+?)>/) || raw.match(/[\w.-]+@[\w.-]+/);
      const emailAddr = emailMatch ? (emailMatch[1] || emailMatch[0]) : null;
      if (emailAddr) {
        importantSenders.push(emailAddr.toLowerCase());
        const domain = emailAddr.split('@')[1];
        if (domain && !publicDomains.includes(domain)) importantDomains.push(domain.toLowerCase());
      }
    }

    const uniqueSenders = [...new Set(importantSenders)].slice(0, 20);
    const uniqueDomains = [...new Set(importantDomains)].slice(0, 10);

    if (uniqueSenders.length > 0 || uniqueDomains.length > 0) {
      await db.insert(priorityRules)
        .values({
          userId,
          importantSenders: uniqueSenders,
          importantDomains: uniqueDomains,
          importantKeywords: [],
          unimportantSenders: [],
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: priorityRules.userId,
          set: {
            importantSenders: uniqueSenders,
            importantDomains: uniqueDomains,
            updatedAt: new Date(),
          },
        });
    }

    await db.insert(userPreferences)
      .values({ userId, onboardedAt: new Date(), updatedAt: new Date() })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: { onboardedAt: new Date(), updatedAt: new Date() },
      });

    // Sync Google Contacts for autocomplete (was previously done in the deleted
    // /auth/confirm route). Best-effort: needs the contacts.readonly scope.
    try {
      const accessToken = await getValidGmailToken(userId);
      await syncGoogleContacts(userId, accessToken);
    } catch {
      // Non-fatal — autocomplete falls back to inbox-mined addresses
    }

    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
