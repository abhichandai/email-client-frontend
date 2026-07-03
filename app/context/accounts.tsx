'use client';

import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useUser } from '@clerk/nextjs';

export interface Account {
  id: string;
  provider: 'gmail' | 'outlook';
  email: string;
}

interface AccountContextType {
  accounts: Account[];
  addAccount: (account: Account) => void;
  removeAccount: (id: string) => void;
}

const AccountContext = createContext<AccountContextType>({
  accounts: [],
  addAccount: () => {},
  removeAccount: () => {},
});

export function AccountProvider({ children }: { children: ReactNode }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const { user, isLoaded } = useUser();

  useEffect(() => {
    if (!isLoaded) return;

    // Get account identity from the Clerk session — no tokens client-side
    const email = user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress;
    if (user && email) {
      const gmailAccount: Account = { id: user.id, provider: 'gmail', email };
      setAccounts([gmailAccount]);
      localStorage.setItem('email-accounts', JSON.stringify([gmailAccount]));
      return;
    }

    // Fall back to localStorage for returning users (identity only, no tokens)
    const stored = localStorage.getItem('email-accounts');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        const clean = parsed.map((a: { id: string; provider: 'gmail' | 'outlook'; email: string }) => ({
          id: a.id,
          provider: a.provider,
          email: a.email,
        }));
        setAccounts(clean);
      } catch {
        /* ignore malformed storage */
      }
    }
  }, [isLoaded, user]);

  const addAccount = (account: Account) => {
    setAccounts((prev) => {
      const updated = [...prev.filter((a) => a.id !== account.id), account];
      localStorage.setItem('email-accounts', JSON.stringify(updated));
      return updated;
    });
  };

  const removeAccount = (id: string) => {
    setAccounts((prev) => {
      const updated = prev.filter((a) => a.id !== id);
      localStorage.setItem('email-accounts', JSON.stringify(updated));
      return updated;
    });
  };

  return (
    <AccountContext.Provider value={{ accounts, addAccount, removeAccount }}>
      {children}
    </AccountContext.Provider>
  );
}

export const useAccounts = () => useContext(AccountContext);
