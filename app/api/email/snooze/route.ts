import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../../../../lib/db';
import { emails } from '../../../../lib/schema';

export async function POST(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { emailId, until } = await req.json();
    if (!emailId) return NextResponse.json({ error: 'Missing emailId' }, { status: 400 });

    const db = getDb();
    await db.update(emails)
      .set({ snoozedUntil: until ? new Date(until) : null })
      .where(and(eq(emails.id, emailId), eq(emails.userId, userId)));

    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
