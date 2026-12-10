import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Flag, MessageSquareOff } from 'lucide-react';
import { getSession } from '@/modules/auth';
import { getMyReports } from '@/modules/reports/actions';
import { REPORT_CATEGORY_LABELS } from '@/lib/config/constants';
import { ROUTES } from '@/lib/config/routes';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import TimeAgo from '@/components/ui/TimeAgo';
import { cn } from '@/lib/utils/cn';
import type { MyReportListItem } from '@/modules/reports/types';
import { ReportAppealForm } from '@/components/reports/report-appeal-form';

export const metadata: Metadata = {
  title: 'My Reports - Sastram',
  description: 'Track the status of reports you have submitted.',
};

const STATUS_STYLES: Record<MyReportListItem['status'], string> = {
  PENDING:
    'bg-yellow-500/10 text-yellow-600 border-yellow-200 dark:bg-yellow-500/20 dark:text-yellow-400 dark:border-yellow-500/20',
  RESOLVED:
    'bg-green-500/10 text-green-600 border-green-200 dark:bg-green-500/20 dark:text-green-400 dark:border-green-500/20',
  DISMISSED:
    'bg-field text-ink-3 border-line dark:bg-field dark:text-ink-3 dark:border-line',
};

const STATUS_LABELS: Record<MyReportListItem['status'], string> = {
  PENDING: 'Pending review',
  RESOLVED: 'Report resolved',
  DISMISSED: 'Report dismissed',
};

const OUTCOME_LABELS: Record<NonNullable<MyReportListItem['reporterOutcomeCategory']>, string> = {
  NO_VIOLATION: 'No violation found',
  ACTION_TAKEN: 'Action taken',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
  WRONG_CHANNEL: 'Wrong reporting channel',
  ALREADY_RESOLVED: 'Already resolved',
};

function ReportCard({ report }: { report: MyReportListItem }) {
  const categoryLabel = REPORT_CATEGORY_LABELS[report.category] ?? report.category;
  const isRemoved = report.target.message.deletedAt !== null;

  return (
    <Card className="bg-surface border-line">
      <CardContent className="p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge className={cn('border', STATUS_STYLES[report.status])}>
              {STATUS_LABELS[report.status]}
            </Badge>
            <Badge variant="outline" className="border-line text-ink-2">
              {categoryLabel}
            </Badge>
            {isRemoved && (
              <Badge variant="outline" className="border-line text-ink-3 gap-1">
                <MessageSquareOff className="h-3 w-3" aria-hidden="true" />
                Message removed
              </Badge>
            )}
          </div>
          <p className="text-xs text-ink-3">
            Submitted <TimeAgo date={report.createdAt} />
          </p>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wide text-ink-3">Reported message</p>
          <div className="rounded-control border border-line/50 bg-field p-4">
            <p className="text-sm text-ink whitespace-pre-wrap break-words">{report.target.message.excerpt}</p>
          </div>
        </div>

        {report.reporterOutcomeCategory && (
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-ink-3">Outcome</p>
            <p className="text-sm text-ink-2">{OUTCOME_LABELS[report.reporterOutcomeCategory]}</p>
          </div>
        )}

        {report.appeal && (
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-ink-3">Appeal</p>
            <p className="text-sm text-ink-2">
              {report.appeal.status === 'PENDING' ? 'Appeal pending review' : report.appeal.status === 'APPROVED' ? 'Appeal approved' : 'Appeal reviewed'}
            </p>
          </div>
        )}

        {report.details && (
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-ink-3">Your note</p>
            <p className="text-sm text-ink-2 whitespace-pre-wrap break-words">{report.details}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-3 pt-2 border-t border-line/50">
          <div className="flex items-center gap-2 min-w-0">
            <span className="shrink-0">Thread:</span>
            <Link
              href={ROUTES.THREAD(report.target.thread.slug)}
              className="text-brand hover:text-brand/80 underline truncate"
            >
              {report.target.thread.name}
            </Link>
          </div>
          {report.status !== 'PENDING' && (
            <p className="shrink-0">
              Last activity{' '}
              <TimeAgo date={report.updatedAt} />
              <span className="sr-only"> (status may have changed; timestamp is an approximate last update)</span>
            </p>
          )}
        </div>

        {report.status !== 'PENDING' && !report.appeal && (
          <div className="pt-2">
            <ReportAppealForm reportId={report.id} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default async function MyReportsPage() {
  const session = await getSession();
  if (!session?.user) {
    redirect('/login');
  }

  const result = await getMyReports({});
  const reports = result.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Flag className="h-6 w-6 text-ink" aria-hidden="true" />
        <div>
          <h1 className="font-serif-heading text-2xl text-ink">My Reports</h1>
          <p className="text-sm text-ink-3 mt-1">
            Track the status of reports you&apos;ve submitted. Moderator actions and identities are kept private.
          </p>
          <p className="text-xs text-ink-3 mt-2">
            <span className="font-medium text-ink-2">Status:</span> Pending review; Report resolved; Report dismissed.{' '}
            <span className="font-medium text-ink-2">Templated outcome when available:</span> Action taken; No violation found;
            Insufficient evidence; Wrong reporting channel; Already resolved. Moderator actions and identities stay private.
          </p>
        </div>
      </div>

      {result.error && (
        <Card className="bg-surface border-line">
          <CardContent className="p-6 text-center text-ink-3">
            {result.error}
          </CardContent>
        </Card>
      )}

      {!result.error && reports.length === 0 ? (
        <Card className="bg-surface border-line border-dashed shadow-none">
          <CardContent className="p-10 text-center flex flex-col items-center">
            <div className="w-14 h-14 rounded-full bg-field flex items-center justify-center mb-4">
              <Flag className="h-6 w-6 text-ink-2" aria-hidden="true" />
            </div>
            <p className="text-lg font-semibold text-ink">No reports yet</p>
            <p className="text-sm text-ink-3 mt-1 max-w-sm">
              When you report a message, you&apos;ll be able to track its status here.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {!result.error && reports.length > 0 && (
        <div className="space-y-4" aria-label="Your submitted reports">
          {reports.map((report) => (
            <ReportCard key={report.id} report={report} />
          ))}
        </div>
      )}
    </div>
  );
}
