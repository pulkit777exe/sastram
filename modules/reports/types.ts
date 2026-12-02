import type { ReportAppealStatus, ReportCategory, ReportOutcomeCategory, ReportStatus, UserStatus } from '@prisma/client';

/**
 * Report domain types
 */

export interface Report {
  id: string;
  messageId: string;
  reporterId: string | null;
  category: ReportCategory;
  details: string | null;
  status: ReportStatus;
  resolvedBy: string | null;
  resolution: string | null;
  resolver: {
    id: string;
    name: string | null;
    email: string;
  } | null;
  createdAt: Date;
  updatedAt: Date;
  message: {
    id: string;
    content: string;
    createdAt: Date;
    sender: {
      id: string;
      name: string | null;
      email: string;
      image: string | null;
    } | null;
    thread: {
      id: string;
      name: string;
      slug: string;
    };
  };
  reporter: {
    id: string;
    name: string | null;
    email: string;
  } | null;
}

export interface ReportWithContext extends Report {
  categoryLabel: string;
  threadContext: {
    threadTitle: string;
    threadSlug: string;
    messageCount: number;
    surroundingMessages: Array<{
      id: string;
      content: string;
      senderId: string;
      senderName: string | null;
      createdAt: Date;
      isReported: boolean;
    }>;
  };
  reporterProfile: {
    id: string;
    name: string | null;
    email: string;
    createdAt: Date;
    totalReports: number;
  } | null;
  reportedUserProfile: {
    id: string;
    name: string | null;
    email: string;
    createdAt: Date;
    status: UserStatus;
    trustScore: number;
    violationHistory: Array<{
      id: string;
      action: string;
      reason: string;
      createdAt: Date;
    }>;
  };
  aiAnalysis: {
    toxicityScore: number;
    categories: string[];
    confidence: number;
    recommendedAction: string;
  } | null;
  similarReports: Array<{
    id: string;
    category: string;
    status: ReportStatus;
    createdAt: Date;
  }>;
  reportCount: number;
}

export interface ReportQueueItem {
  id: string;
  category: ReportCategory;
  status: ReportStatus;
  createdAt: Date;
  reportCount: number;
  message: {
    id: string;
    content: string;
    sender: {
      id: string;
      name: string | null;
    };
    thread: {
      name: string;
      slug: string;
    };
  };
  aiConfidence: number | null;
}

export interface ReportStats {
  total: number;
  pending: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  resolvedToday: number;
  autoModActions: number;
}

/** Reporter-safe report list item. No moderation/resolution/sender PII fields. */
export interface MyReportListItem {
  id: string;
  category: ReportCategory;
  status: ReportStatus;
  reporterOutcomeCategory: ReportOutcomeCategory | null;
  details: string | null;
  createdAt: Date;
  updatedAt: Date;
  appeal: {
    status: ReportAppealStatus;
    createdAt: Date;
    resolvedAt: Date | null;
  } | null;
  target: {
    thread: {
      id: string;
      name: string;
      slug: string;
    };
    message: {
      id: string;
      excerpt: string;
      createdAt: Date;
      deletedAt: Date | null;
    };
  };
}
