import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { eq } from 'drizzle-orm';
import { getDb } from '../../../lib/db';
import { priorityRules } from '../../../lib/schema';

type RulesRow = typeof priorityRules.$inferSelect;

// Keep the snake_case response shape the settings page expects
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

export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const db = getDb();
  const row = (await db.select().from(priorityRules)
    .where(eq(priorityRules.userId, userId)).limit(1))[0];
  return NextResponse.json(mapRules(row) || {});
}

export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const rules = await request.json();
  // Support both snake_case (from settings page) and camelCase (legacy) key names
  const values = {
    userId,
    importantSenders: rules.important_senders ?? rules.importantSenders ?? [],
    importantDomains: rules.important_domains ?? rules.importantDomains ?? [],
    importantKeywords: rules.important_keywords ?? rules.importantKeywords ?? [],
    unimportantSenders: rules.unimportant_senders ?? rules.unimportantSenders ?? [],
    updatedAt: new Date(),
  };

  try {
    const db = getDb();
    const [row] = await db.insert(priorityRules).values(values)
      .onConflictDoUpdate({
        target: priorityRules.userId,
        set: {
          importantSenders: values.importantSenders,
          importantDomains: values.importantDomains,
          importantKeywords: values.importantKeywords,
          unimportantSenders: values.unimportantSenders,
          updatedAt: values.updatedAt,
        },
      })
      .returning();
    return NextResponse.json(mapRules(row));
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
