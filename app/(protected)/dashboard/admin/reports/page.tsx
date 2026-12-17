import { assertCanModerate, getSession } from '@/modules/auth';
import { getReports, getReportStats } from '@/modules/reports/actions';
import { getPendingReportAppeals } from '@/modules/appeals/actions';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Flag, CheckCircle, Eye } from 'lucide-react';
import Link from 'next/link';
import TimeAgo from '@/components/ui/TimeAgo';
import { ReportActions } from '@/components/admin/report-actions';
import { ReportAppealActions } from '@/components/admin/report-appeal-actions';
import { Report } from '@/modules/reports';
import { REPORT_CATEGORY_LABELS } from '@/lib/config/constants';
import { cn } from '@/lib/utils/cn';

const REPORT_PAGE_SIZE = 24;

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ pendingPage?: string }> }) {
  const session = await getSession();
  if (!session) return null;
  assertCanModerate(session.user);

  const requested = Number((await searchParams).pendingPage ?? 1);
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const offset = (page - 1) * REPORT_PAGE_SIZE;
  const [pending, reviewed, appeals, stats] = await Promise.all([
    getReports({ status: 'PENDING', offset, limit: REPORT_PAGE_SIZE + 1 }),
    getReports({ status: 'REVIEWED', limit: REPORT_PAGE_SIZE }),
    getPendingReportAppeals(),
    getReportStats(),
  ]);
  const pendingReports = (pending.data ?? []).slice(0, REPORT_PAGE_SIZE);
  const hasNext = (pending.data?.length ?? 0) > REPORT_PAGE_SIZE;
  const resolvedReports = reviewed.data ?? [];
  const pendingAppeals = appeals.data ?? [];
  const listUnavailable = !pending.ok || !reviewed.ok || !appeals.ok;

  return (
    <div className="space-y-8">
      <header className="rounded-card border border-line bg-surface p-4 md:p-8 text-ink shadow-linear-xl">
        <p className="text-xs uppercase tracking-widest text-ink-3">Admin Workspace</p>
        <h1 className="mt-3 text-3xl font-semibold">Reports Management</h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-3">
          Review and manage user reports to keep the community safe and respectful.
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="bg-surface border-line">
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-ink-3">Total Reports</p>
                <p className="text-2xl font-bold text-ink mt-1">{stats.data?.total ?? '—'}</p>
              </div>
              <Flag className="h-8 w-8 text-ink-3" />
            </div>
          </CardContent>
        </Card>
        <Card className="bg-surface border-line">
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-ink-3">Pending</p>
                <p className="text-2xl font-bold text-yellow-500 mt-1">{stats.data?.pending ?? '—'}</p>
              </div>
              <Eye className="h-8 w-8 text-yellow-500/50" />
            </div>
          </CardContent>
        </Card>
        <Card className="bg-surface border-line">
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-ink-3">Resolved</p>
                <p className="text-2xl font-bold text-green-500 mt-1">{stats.data ? stats.data.total - stats.data.pending : '—'}</p>
              </div>
              <CheckCircle className="h-8 w-8 text-green-500/50" />
            </div>
          </CardContent>
        </Card>
      </div>

      {listUnavailable && (
        <p role="alert" className="rounded-control border border-line p-3 text-sm text-ink">
          Some reports could not be loaded. Refresh the page to try again.
        </p>
      )}
      <section className="space-y-6">
        {pendingAppeals.length > 0 && (
          <div>
            <h2 className="text-xl font-semibold text-ink mb-4">Report Appeals</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {pendingAppeals.map((appeal) => (
                <Card key={appeal.id} className="bg-surface border-line">
                  <CardContent className="p-6 space-y-3">
                    <div className="flex items-center gap-2">
                      <Badge className="bg-amber-500/10 text-amber-700 border border-amber-500/20">Appeal pending</Badge>
                      <span className="text-xs text-ink-3"><TimeAgo date={appeal.createdAt} /></span>
                    </div>
                    <div className="text-sm text-ink-2">
                      <p><span className="text-ink-3">Reporter:</span> {appeal.report.reporter?.name || appeal.report.reporter?.email || 'Unknown'}</p>
                      <p><span className="text-ink-3">Thread:</span> {appeal.report.message.thread.name}</p>
                      <p><span className="text-ink-3">Category:</span> {REPORT_CATEGORY_LABELS[appeal.report.category] ?? appeal.report.category}</p>
                    </div>
                    <div className="bg-field rounded-control p-3 border border-line/50">
                      <p className="text-xs text-ink-3 mb-1">Appeal reason:</p>
                      <p className="text-sm text-ink whitespace-pre-wrap break-words">{appeal.reason}</p>
                    </div>
                    <div className="bg-field rounded-control p-3 border border-line/50">
                      <p className="text-xs text-ink-3 mb-1">Reported message:</p>
                      <p className="text-sm text-ink whitespace-pre-wrap break-words">{appeal.report.message.content}</p>
                    </div>
                    <ReportAppealActions reportId={appeal.reportId} />
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        )}

        <div>
          <h2 className="text-xl font-semibold text-ink mb-4">Pending Reports</h2>
          {pending.ok && pendingReports.length === 0 ? (
            <Card className="bg-surface border-line">
              <CardContent className="p-4 md:p-8 text-center">
                <p className="text-ink-3">{page === 1 ? 'No pending reports' : 'No pending reports on this page'}</p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {pendingReports.map((report) => (
                <ReportCard key={report.id} report={report} />
              ))}
          </div>
          )}
          {pending.ok && (page > 1 || hasNext) && (
            <nav aria-label="Pending reports pages" className="mt-4 flex flex-wrap items-center gap-4 text-sm">
              {page > 1 && <Link className="underline" href={`?pendingPage=${page - 1}`}>Previous</Link>}
              <span className="text-ink-3">Page {page}</span>
              {hasNext && <Link className="underline" href={`?pendingPage=${page + 1}`}>Next</Link>}
            </nav>
          )}
      </div>

        {resolvedReports.length > 0 && (
          <div>
            <h2 className="text-xl font-semibold text-ink mb-4">Recently Reviewed Reports</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {resolvedReports.map((report) => (
                <ReportCard key={report.id} report={report} />
              ))}
          </div>
        </div>
        )}
      </section>
    </div>
  );
}

function getDisplayName(entity: { name?: string | null; email?: string | null } | null | undefined): string {
  if (entity?.name) return entity.name;
  if (entity?.email) return entity.email;
  return 'Unknown';
}

function ReportCard({ report }: { report: Report }) {
  const statusColors = {
    PENDING:
      'bg-yellow-500/10 text-yellow-600 border-yellow-200 dark:bg-yellow-500/20 dark:text-yellow-400 dark:border-yellow-500/20',
    RESOLVED:
      'bg-green-500/10 text-green-600 border-green-200 dark:bg-green-500/20 dark:text-green-400 dark:border-green-500/20',
    DISMISSED:
      'bg-field text-ink-3 border-line dark:bg-field dark:text-ink-3 dark:border-line',
  };

  return (
    <Card className="bg-surface border-line">
      <CardContent className="p-6">
        <div className="flex items-start justify-between mb-4">
          <div className="flex-1">
            <div className="flex items-center gap-3 mb-2">
              <Badge
                className={cn('border', statusColors[report.status as keyof typeof statusColors])}
              >
                {report.status}
              </Badge>
              <span className="text-xs text-ink-3">
                <TimeAgo date={report.createdAt} />
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 mb-4">
              <Badge variant="outline" className="border-line">
                {REPORT_CATEGORY_LABELS[report.category] ?? report.category}
              </Badge>
              {report.details && (
                <p className="text-sm text-ink/80">{report.details}</p>
              )}
            </div>
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2">
                <span className="text-ink-3">Reported by:</span>
                <span className="text-ink font-medium">{getDisplayName(report.reporter)}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-ink-3">Message from:</span>
                <span className="text-ink font-medium">{getDisplayName(report.message.sender)}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-ink-3">Thread:</span>
                <Link
                  href={`/dashboard/threads/${report.message.thread.slug}`}
                  className="text-brand hover:text-brand/80 underline"
                >
                  {report.message.thread.name}
                </Link>
              </div>
            </div>
          </div>
        </div>

        <div className="bg-field rounded-control p-4 mb-4 border border-line/50">
          <p className="text-xs text-ink-3 mb-1">Reported Message:</p>
          <p className="text-sm text-ink">{report.message.content}</p>
        </div>

        {report.status === 'PENDING' && <ReportActions reportId={report.id} />}

        {report.resolvedBy && (
          <div className="mt-4 pt-4 border-t border-line">
            <p className="text-xs text-ink-3">
              Resolved by{' '}
              <span title={report.resolvedBy}>
                {report.resolver ? getDisplayName(report.resolver) : report.resolvedBy}
              </span>{' '}
              on <TimeAgo date={report.updatedAt} />
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
