import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getSession } from '@/modules/auth';
import {
  getPendingDistinctReporterCount,
  getPublicKnowledgeBySlug,
  shouldSoftHidePublicThread,
} from '@/lib/public-content/thread';
import { ROUTES } from '@/lib/config/routes';
import { explainResolution, summarizeClaimSignal } from '@/lib/utils/resolution-explanation';
import { prisma } from '@/lib/infrastructure/prisma';

export const revalidate = 300;

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = await getPublicKnowledgeBySlug(slug);
  if (!page) return {};
  const pendingDistinctReporters = await getPendingDistinctReporterCount(page.thread.id);
  if (shouldSoftHidePublicThread(pendingDistinctReporters)) return { robots: { index: false, follow: false } };
  const siteUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
  const url = `${siteUrl}/k/${page.thread.slug}`;
  const description =
    page.thread.aiSummary?.trim() || page.thread.description?.trim() || page.thread.name;
  return {
    title: page.thread.name,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { title: page.thread.name, description, url, type: 'article' },
    twitter: { card: 'summary_large_image', title: page.thread.name, description },
  };
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(date);
}

export default async function KnowledgePage({ params }: Props) {
  const { slug } = await params;
  const [page, session] = await Promise.all([getPublicKnowledgeBySlug(slug), getSession()]);
  if (!page) notFound();

  const pendingDistinctReporters = await getPendingDistinctReporterCount(page.thread.id);
  const softHidden = shouldSoftHidePublicThread(pendingDistinctReporters);

  if (softHidden) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10 md:px-6">
        <nav className="mb-6 text-sm text-ink-3">
          <Link href="/" className="hover:text-ink">Sastram</Link>
          <span className="mx-2">/</span>
          <span className="text-ink-2">Knowledge</span>
        </nav>

        <header className="space-y-3">
          <span className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-ink-3">
            Under moderation review
          </span>
          <h1 className="font-serif-heading text-3xl leading-tight text-ink md:text-4xl">{page.thread.name}</h1>
        </header>

        <section className="mt-8 rounded-card border border-amber-200 bg-amber-50 p-5" aria-labelledby="moderation-review-heading">
          <h2 id="moderation-review-heading" className="text-sm font-semibold uppercase tracking-wide text-amber-900">
            Under moderation review
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-amber-900">
            This public knowledge page has received reports and is temporarily limited while it is reviewed. This does not mean
            the content violated a policy.
          </p>
          <p className="mt-3 text-sm leading-relaxed text-amber-900">
            If you need to report a concern, signed-in users can report specific messages from the discussion view where
            available. For copyright or takedown requests, see our{' '}
            <Link href="/dmca" className="font-medium underline underline-offset-2">
              Copyright &amp; Takedown Notice
            </Link>
            .
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            {session ? (
              <Link
                href={`/dashboard/threads/${page.thread.slug}`}
                className="rounded-control bg-brand px-4 py-2 text-sm font-medium text-white"
              >
                Open in dashboard
              </Link>
            ) : (
              <Link
                href={`${ROUTES.LOGIN}?redirect=/dashboard/threads/${page.thread.slug}`}
                className="rounded-control border border-amber-300 bg-white px-4 py-2 text-sm font-medium text-amber-900"
              >
                Sign in to view discussion
              </Link>
            )}
            <Link
              href="/dmca"
              className="rounded-control border border-amber-300 bg-white px-4 py-2 text-sm font-medium text-amber-900"
            >
              View takedown notice
            </Link>
          </div>
        </section>
      </main>
    );
  }

  const thread = page.thread as typeof page.thread & { isOutdated?: boolean | null; verifiedBy?: string | null };
  const claimRows = await prisma.claim.findMany({
    where: {
      message: { threadId: page.thread.id, deletedAt: null },
      OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }],
    },
    select: { status: true },
  });
  const claimSignal = summarizeClaimSignal(claimRows);
  const trustExplanation = explainResolution({
    score: thread.resolutionScore,
    verifiedAt: thread.verifiedAt,
    verifiedBy: thread.verifiedBy ?? null,
    lastVerifiedAt: thread.lastVerifiedAt,
    isOutdated: thread.isOutdated ?? false,
    claimSignal,
  });
  const siteUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
  const canonical = `${siteUrl}/k/${page.thread.slug}`;
  const qaJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'QAPage',
    mainEntity: {
      '@type': 'Question',
      name: page.thread.name,
      text: page.thread.description || page.thread.name,
      answerCount: 1,
      acceptedAnswer: {
        '@type': 'Answer',
        text: page.synthesizedContent,
        url: canonical,
        dateCreated: page.thread.createdAt.toISOString(),
        ...(page.thread.verifiedAt ? { dateModified: page.thread.verifiedAt.toISOString() } : {}),
        author: { '@type': 'Organization', name: 'Sastram' },
      },
    },
  };

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 md:px-6">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(qaJsonLd).replace(/</g, '\\u003c') }}
      />
      <nav className="mb-6 text-sm text-ink-3">
        <Link href="/" className="hover:text-ink">Sastram</Link>
        <span className="mx-2">/</span>
        <span className="text-ink-2">Knowledge</span>
      </nav>

      <header className="space-y-3">
        <span className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-2">
          Verified knowledge · v{page.version}
        </span>
        <h1 className="font-serif-heading text-3xl leading-tight text-ink md:text-4xl">{page.thread.name}</h1>
        <p className="text-sm text-ink-3">
          Updated {formatDate(page.updatedAt)} · {page.thread._count.messages} source messages
        </p>
      </header>

      <article className="mt-8 rounded-card border border-line bg-surface p-6 shadow-card">
        <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-ink">{page.synthesizedContent}</div>
        <p className="mt-4 text-xs text-ink-3">AI-estimated synthesis of a verified public discussion.</p>
      </article>

      <section className="mt-6 rounded-card border border-line bg-surface p-5 shadow-card">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-3">Trust signals (AI-estimated)</h2>
          {typeof page.thread.resolutionScore === 'number' ? (
            <p className="text-sm font-semibold tabular-nums text-ink">
              {Math.round(page.thread.resolutionScore)}/100
              {trustExplanation.effectiveScore != null && trustExplanation.confidence < 1 ? (
                <span className="ml-2 text-xs font-medium text-ink-3">effective {trustExplanation.effectiveScore}/100</span>
              ) : null}
            </p>
          ) : null}
        </div>
        <ul className="mt-3 space-y-2">
          {trustExplanation.factors.map((f) => (
            <li key={f.key} className="text-sm leading-relaxed text-ink-2">
              <span
                className={
                  f.tone === 'critical'
                    ? 'font-medium text-sai-red'
                    : f.tone === 'warning'
                      ? 'font-medium text-sai-orange'
                      : f.tone === 'positive'
                        ? 'font-medium text-emerald-700'
                        : 'font-medium text-ink'
                }
              >
                {f.label}:
              </span>{' '}
              {f.detail}
            </li>
          ))}
        </ul>
        {trustExplanation.hints.length > 0 ? (
          <p className="mt-3 text-xs text-ink-3">Strengthen trust: {trustExplanation.hints.slice(0, 2).join(' ')}</p>
        ) : null}
      </section>

      <section className="mt-8 flex flex-wrap gap-3">
        <Link href={`/q/${page.thread.slug}`} className="rounded-control border border-line bg-surface px-4 py-2 text-sm font-medium text-ink">
          View discussion
        </Link>
        <Link href={`${ROUTES.LOGIN}?redirect=/dashboard/threads/${page.thread.slug}`} className="rounded-control bg-brand px-4 py-2 text-sm font-medium text-white">
          Sign in to verify, fork, or ask
        </Link>
      </section>
    </main>
  );
}
