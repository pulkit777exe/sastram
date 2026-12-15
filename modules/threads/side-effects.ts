export interface ThreadActivityRecord {
  userId: string;
  type: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}

export interface ThreadSideEffectsPort {
  // enqueueInitialAiJobs removed: DNA/score jobs are written to the
  // transactional outbox inside createThread's $transaction (write.ts).
  revalidateThreadPage: (slug: string | null) => void;
  revalidateDashboard: () => void;
  recordActivity: (args: ThreadActivityRecord) => Promise<unknown>;
  slugExists: (slug: string) => Promise<boolean>;
  /** Fire-and-forget: never throws, best-effort expertise refresh. */
  refreshExpertise: (userId: string) => void;
  copyThreadTags: (sourceThreadId: string, destThreadId: string) => Promise<void>;
}
