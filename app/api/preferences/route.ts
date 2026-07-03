import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { eq } from 'drizzle-orm';
import { getDb } from '../../../lib/db';
import { userPreferences } from '../../../lib/schema';

export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const db = getDb();
  const row = (await db.select({ signature: userPreferences.signature })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1))[0];

  return NextResponse.json({ signature: row?.signature || '' });
}

export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { signature } = await req.json();

  const db = getDb();
  await db.insert(userPreferences)
    .values({ userId, signature: signature || '', updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: { signature: signature || '', updatedAt: new Date() },
    });

  return NextResponse.json({ success: true });
}
