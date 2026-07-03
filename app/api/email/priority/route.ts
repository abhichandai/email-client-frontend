import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, desc, eq, ilike } from 'drizzle-orm';
import { getDb } from '../../../../lib/db';
import { emails, priorityRules } from '../../../../lib/schema';

type EmailRow = typeof emails.$inferSelect;

// Map DB rows back to the camelCase shape the frontend expects
function mapDbEmail(row: EmailRow) {
  return {
    id: row.id,
    provider: row.provider,
    from: row.fromAddress,
    subject: row.subject,
    date: row.date,
    snippet: row.snippet,
    isRead: row.isRead,
    threadId: row.threadId,
    accountEmail: row.accountEmail,
    priority: row.priority,
    reason: row.priorityReason,
    priority_override: row.priorityOverride,
  };
}

export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const db = getDb();
  const { emailId, priority, senderEmail, addToRules } = await request.json();

  if (addToRules && senderEmail) {
    // 1. Update priority_rules
    const existing = (await db.select().from(priorityRules)
      .where(eq(priorityRules.userId, userId)).limit(1))[0];

    let importantSenders = existing?.importantSenders || [];
    let unimportantSenders = existing?.unimportantSenders || [];
    const importantDomains = existing?.importantDomains || [];
    const importantKeywords = existing?.importantKeywords || [];

    if (priority === 'HIGH') {
      importantSenders = [...new Set([...importantSenders, senderEmail])];
      unimportantSenders = unimportantSenders.filter((s: string) => s !== senderEmail);
    } else if (priority === 'LOW') {
      unimportantSenders = [...new Set([...unimportantSenders, senderEmail])];
      importantSenders = importantSenders.filter((s: string) => s !== senderEmail);
    } else if (priority === 'MEDIUM') {
      // Remove from both lists — let AI decide (but set MEDIUM for now)
      importantSenders = importantSenders.filter((s: string) => s !== senderEmail);
      unimportantSenders = unimportantSenders.filter((s: string) => s !== senderEmail);
    }

    await db.insert(priorityRules)
      .values({ userId, importantSenders, importantDomains, importantKeywords, unimportantSenders, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: priorityRules.userId,
        set: { importantSenders, importantDomains, importantKeywords, unimportantSenders, updatedAt: new Date() },
      });

    // 2. Bulk-update ALL emails from this sender in DB — no Gmail sync needed
    // Match on from_address containing the sender email
    await db.update(emails)
      .set({ priority, priorityOverride: priority })
      .where(and(eq(emails.userId, userId), ilike(emails.fromAddress, `%${senderEmail}%`)));

    // 3. Return all updated emails so the UI can refresh from DB
    const updatedEmails = await db.select().from(emails)
      .where(eq(emails.userId, userId))
      .orderBy(desc(emails.date));

    return NextResponse.json({ success: true, updatedEmails: updatedEmails.map(mapDbEmail) });

  } else {
    // Single email override only
    await db.update(emails)
      .set({ priority, priorityOverride: priority })
      .where(and(eq(emails.id, emailId), eq(emails.userId, userId)));

    return NextResponse.json({ success: true, updatedEmails: null });
  }
}
