import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../../../../lib/db';
import { emails } from '../../../../lib/schema';

export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { emailId, isComplete, threadId } = await request.json();

  const db = getDb();
  if (threadId) {
    // Mark entire thread complete
    await db.update(emails).set({ isComplete })
      .where(and(eq(emails.userId, userId), eq(emails.threadId, threadId)));
  } else {
    await db.update(emails).set({ isComplete })
      .where(and(eq(emails.id, emailId), eq(emails.userId, userId)));
  }

  return NextResponse.json({ success: true });
}
