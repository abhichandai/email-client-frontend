import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../../../../lib/db';
import { emails } from '../../../../lib/schema';
import { getValidGmailToken } from '../../../../lib/gmail-token';

export async function POST(req: NextRequest) {
  try {
    const { emailId } = await req.json();
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    // Remove INBOX label in Gmail (archive = remove from inbox without trashing)
    try {
      const accessToken = await getValidGmailToken(userId);
      await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${emailId}/modify`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ removeLabelIds: ['INBOX'] }),
      });
    } catch {
      // If token fetch fails, still remove from local cache
    }

    // Remove from cache
    const db = getDb();
    await db.delete(emails).where(and(eq(emails.id, emailId), eq(emails.userId, userId)));

    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
