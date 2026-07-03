-- FocusKeep schema on Neon. user_id columns hold Clerk user IDs (text).
-- No RLS: per-user isolation is enforced in the app layer (WHERE user_id = ...).

CREATE TABLE IF NOT EXISTS priority_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL UNIQUE,
  important_senders   text[] DEFAULT '{}',
  important_domains   text[] DEFAULT '{}',
  important_keywords  text[] DEFAULT '{}',
  unimportant_senders text[] DEFAULT '{}',
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS emails (
  id text NOT NULL,
  user_id text NOT NULL,
  provider text NOT NULL DEFAULT 'gmail',
  account_email text,
  from_address text,
  subject text,
  date timestamptz,
  snippet text,
  is_read boolean DEFAULT false,
  thread_id text,
  priority text DEFAULT 'MEDIUM',
  priority_reason text,
  priority_override text,
  body text,
  body_html text,
  fetched_at timestamptz,
  is_sent boolean DEFAULT false,
  snoozed_until timestamptz,
  is_complete boolean DEFAULT false,
  is_marketing boolean DEFAULT false,
  raw_date text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  PRIMARY KEY (id, user_id)
);

CREATE INDEX IF NOT EXISTS emails_user_id_idx  ON emails(user_id);
CREATE INDEX IF NOT EXISTS emails_date_idx     ON emails(user_id, date DESC);
CREATE INDEX IF NOT EXISTS emails_priority_idx ON emails(user_id, priority);
CREATE INDEX IF NOT EXISTS emails_sent_idx     ON emails(user_id, is_sent) WHERE is_sent = true;
CREATE INDEX IF NOT EXISTS emails_snoozed_idx  ON emails(user_id, snoozed_until);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id text PRIMARY KEY,
  onboarded_at timestamptz,
  default_tab text DEFAULT 'ALL',
  signature text DEFAULT '',
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  email text NOT NULL,
  name text,
  photo_url text,
  source text DEFAULT 'google_contacts',
  frequency integer DEFAULT 0,
  synced_at timestamptz DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS contacts_user_email_uq ON contacts(user_id, email);
CREATE INDEX IF NOT EXISTS contacts_user_id_idx ON contacts(user_id);
