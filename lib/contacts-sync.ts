import { sql } from 'drizzle-orm';
import { getDb } from './db';
import { contacts } from './schema';

/**
 * Syncs Google Contacts into the contacts table for autocomplete.
 * Requires the contacts.readonly scope on the Clerk Google connection;
 * if the scope is missing the People API call fails and we exit quietly.
 */
export async function syncGoogleContacts(userId: string, accessToken: string) {
  const rows: (typeof contacts.$inferInsert)[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      personFields: 'names,emailAddresses,photos',
      pageSize: '1000',
      ...(pageToken ? { pageToken } : {}),
    });
    const res = await fetch(`https://people.googleapis.com/v1/people/me/connections?${params}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) break;
    const data = await res.json();

    for (const person of data.connections || []) {
      const emails: { value: string }[] = person.emailAddresses || [];
      const name: string | null = person.names?.[0]?.displayName || null;
      const photo: string | null = person.photos?.[0]?.url || null;

      for (const { value: email } of emails) {
        if (email) {
          rows.push({
            userId,
            email: email.toLowerCase(),
            name,
            photoUrl: photo,
            source: 'google_contacts',
          });
        }
      }
    }

    pageToken = data.nextPageToken;
  } while (pageToken);

  if (rows.length === 0) return;

  const db = getDb();
  // Dedupe within the batch (a person can list the same address twice)
  const seen = new Set<string>();
  const unique = rows.filter((r) => {
    if (seen.has(r.email)) return false;
    seen.add(r.email);
    return true;
  });

  for (let i = 0; i < unique.length; i += 500) {
    await db
      .insert(contacts)
      .values(unique.slice(i, i + 500))
      .onConflictDoUpdate({
        target: [contacts.userId, contacts.email],
        set: {
          name: sql`excluded.name`,
          photoUrl: sql`excluded.photo_url`,
          syncedAt: sql`now()`,
        },
      });
  }
}
