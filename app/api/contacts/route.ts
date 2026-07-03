import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { and, desc, eq, ilike, or } from 'drizzle-orm';
import { getDb } from '../../../lib/db';
import { contacts, emails } from '../../../lib/schema';

export async function GET(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const q = new URL(req.url).searchParams.get('q')?.toLowerCase().trim() || '';
    if (q.length < 1) return NextResponse.json({ contacts: [] });

    const db = getDb();
    const pattern = `%${q}%`;

    // Search contacts table (Google Contacts + inbox-mined)
    const contactRows = await db.select({
      email: contacts.email,
      name: contacts.name,
      photoUrl: contacts.photoUrl,
      source: contacts.source,
      frequency: contacts.frequency,
    }).from(contacts)
      .where(and(
        eq(contacts.userId, userId),
        or(ilike(contacts.email, pattern), ilike(contacts.name, pattern)),
      ))
      .orderBy(desc(contacts.frequency))
      .limit(8);

    const contactResults = contactRows.map((c) => ({
      email: c.email,
      name: c.name,
      photo_url: c.photoUrl,
      source: c.source,
      frequency: c.frequency,
    }));

    // Also search from_address in emails table for anyone not in contacts
    const inboxMatches = await db.select({ fromAddress: emails.fromAddress })
      .from(emails)
      .where(and(eq(emails.userId, userId), ilike(emails.fromAddress, pattern)))
      .limit(20);

    // Parse and deduplicate inbox matches against contacts results
    const contactEmails = new Set(contactResults.map((c) => c.email.toLowerCase()));
    const inboxContacts: { email: string; name: string | null; photo_url: null; source: string; frequency: number }[] = [];

    const seen = new Set<string>();
    for (const row of inboxMatches) {
      const raw: string = row.fromAddress || '';
      const match = raw.match(/^(.+?)\s*<(.+?)>$/);
      const email = (match ? match[2] : raw).toLowerCase().trim();
      const name = match ? match[1].replace(/^["']|["']$/g, '').trim() : null;

      if (!email || seen.has(email) || contactEmails.has(email)) continue;
      seen.add(email);
      inboxContacts.push({ email, name, photo_url: null, source: 'inbox', frequency: 0 });
    }

    const all = [...contactResults, ...inboxContacts].slice(0, 8);
    return NextResponse.json({ contacts: all });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
