import { clerkClient } from '@clerk/nextjs/server';

/**
 * Gets a valid Gmail access token for the user from Clerk's OAuth token vault.
 * Clerk refreshes the Google token internally when it expires (requires
 * "offline access" enabled on the Google social connection), so there is no
 * manual probe/refresh loop here.
 *
 * Throws Error('NO_GMAIL_TOKEN') when no Google connection/token exists —
 * callers map this to a SESSION_EXPIRED / 401 response.
 */
export async function getValidGmailToken(userId: string): Promise<string> {
  const client = await clerkClient();
  const res = await client.users.getUserOauthAccessToken(userId, 'google');
  const token = res.data[0]?.token;
  if (!token) throw new Error('NO_GMAIL_TOKEN');
  return token;
}
