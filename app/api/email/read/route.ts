import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../../../../lib/db';
import { emails } from '../../../../lib/schema';
import { getValidGmailToken } from '../../../../lib/gmail-token';

export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { emailId, isRead } = await request.json();

  // Update DB
  const db = getDb();
  await db.update(emails).set({ isRead })
    .where(and(eq(emails.id, emailId), eq(emails.userId, userId)));

  // Update Gmail using server-side token
  try {
    const accessToken = await getValidGmailToken(userId);
    const gmailRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${emailId}/modify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        addLabelIds: isRead ? [] : ['UNREAD'],
        removeLabelIds: isRead ? ['UNREAD'] : [],
      }),
    });
    if (!gmailRes.ok) {
      const err = await gmailRes.text();
      console.error(`Gmail mark-read failed for ${emailId}:`, gmailRes.status, err);
    }
  } catch (e) {
    console.error('Gmail mark-read error:', e);
    // DB update already succeeded — Gmail sync failure is non-fatal
  }

  return NextResponse.json({ success: true });
}
