import type { ComponentProps } from 'react';
import { assertCanModerate, getSession } from '@/modules/auth';
import { getAppeals } from '@/modules/appeals/actions';
import { AppealsList } from '@/components/admin/appeals-list';

export default async function AppealsPage() {
  const session = await getSession();
  if (!session) return null;
  assertCanModerate(session.user);

  const appealsResult = await getAppeals();
  const appeals = appealsResult.data?.appeals ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Appeals</h1>
        <p className="text-muted-foreground">Review and resolve ban appeals from users.</p>
      </div>

      <AppealsList appeals={appeals as unknown as ComponentProps<typeof AppealsList>['appeals']} />
    </div>
  );
}
