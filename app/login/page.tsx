import { SignIn } from '@clerk/nextjs';
import { auth } from '@clerk/nextjs/server';
import { redirect } from 'next/navigation';

export default async function LoginPage() {
  const { userId } = await auth();
  if (userId) redirect('/');

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#0a0a0a',
        fontFamily: "'DM Sans', sans-serif",
        padding: 20,
      }}
    >
      <SignIn routing="hash" forceRedirectUrl="/" signUpForceRedirectUrl="/onboard" />
    </div>
  );
}
