import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import LoginPageClient from './LoginPageClient';
import type { Metadata } from 'next';
import { getSession } from '@/modules/auth';

export const metadata: Metadata = {
  title: 'Sign in or create account - Sastram',
  description: 'Sign in to your Sastram account or create a new one.',
};

export default async function LoginPage() {
  const session = await getSession();
  if (session) {
    redirect('/dashboard');
  }

  return (
    <Suspense fallback={null}>
      <LoginPageClient />
    </Suspense>
  );
}
