'use client';

import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  User,
  Calendar,
  Shield,
  AlertTriangle,
  Clock,
  MessageSquare,
  CheckCircle,
  XCircle,
  AlertCircle,
  Ban,
  Eye,
} from 'lucide-react';
import TimeAgo from '@/components/ui/TimeAgo';
import { cn } from '@/lib/utils/cn';
import type { ReportAction } from './report-action-dialog';
import type { ReportWithContext } from '@/modules/reports/types';

interface ReportReviewPanelProps {
  report: ReportWithContext;
  onAction: (action: ReportAction) => void;
  isLoading?: boolean;
}

const actionButtons = [
  {
    key: 'DISMISS',
    label: 'Allow & Dismiss',
    shortcut: '1',
    icon: CheckCircle,
    variant: 'outline' as const,
    description: 'No violation found; no action taken',
  },
  {
    key: 'REMOVE_MESSAGE',
    label: 'Remove Message',
    shortcut: '2',
    icon: XCircle,
    variant: 'outline' as const,
    description: 'Hide from thread',
  },
  {
    key: 'WARN_USER',
    label: 'Remove + Warn',
    shortcut: '3',
    icon: AlertCircle,
    variant: 'outline' as const,
    description: 'Send official warning',
  },
  {
    key: 'SUSPEND_USER',
    label: 'Remove + Suspend',
    shortcut: '4',
    icon: Clock,
    variant: 'outline' as const,
    description: 'Temporary suspension',
  },
  {
    key: 'BAN_USER',
    label: 'Permanent Ban',
    shortcut: '5',
    icon: Ban,
    variant: 'destructive' as const,
    description: 'Ban user permanently',
  },
] satisfies Array<{ key: ReportAction; label: string; shortcut: string; icon: typeof CheckCircle; variant: 'outline' | 'destructive'; description: string }>;

function getToxicityColor(score: number): string {
  if (score > 0.8) return 'bg-red-500/20 text-red-400';
  if (score > 0.5) return 'bg-orange-500/20 text-orange-400';
  return 'bg-green-500/20 text-green-400';
}

function getTrustScoreColor(score: number): string {
  if (score > 70) return 'text-green-400';
  if (score > 40) return 'text-yellow-400';
  return 'text-red-400';
}

export function ReportReviewPanel({ report, onAction, isLoading }: ReportReviewPanelProps) {
  const [selectedAction, setSelectedAction] = useState<string | null>(null);

  const userProfile = report.reportedUserProfile;
  const threadContext = report.threadContext;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <Card className="bg-surface border-line lg:col-span-1">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <MessageSquare className="w-4 h-4" />
            Thread Context
          </CardTitle>
          <div className="text-xs text-ink-3">{threadContext.threadTitle}</div>
        </CardHeader>
        <CardContent className="space-y-3">
          {threadContext.surroundingMessages.map((msg) => (
            <div
              key={msg.id}
              className={cn(
                'p-3 rounded-control text-sm',
                msg.isReported ? 'bg-red-500/10 border border-red-500/30' : 'bg-field'
              )}
            >
              <div className="flex items-center gap-2 mb-1">
                <span
                  className={cn(
                    'font-medium text-xs',
                    msg.isReported ? 'text-red-400' : 'text-ink'
                  )}
                >
                  {msg.senderName || 'Unknown'}
                </span>
                {msg.isReported && (
                  <Badge className="text-xs bg-red-500/20 text-red-400">Reported</Badge>
                )}
              </div>
              <p
                className={cn('text-xs', msg.isReported ? 'text-red-300' : 'text-ink-3')}
              >
                {msg.content}
              </p>
              <div className="text-xs text-ink-3 mt-1">
                <TimeAgo date={msg.createdAt} />
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card className="bg-surface border-line lg:col-span-1">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" />
            Report Details
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <h4 className="text-xs font-medium text-ink-3 mb-2">Report Reasons</h4>
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline" className="border-line">
                {report.categoryLabel}
              </Badge>
              {report.reportCount > 1 && (
                <Badge variant="secondary">+{report.reportCount - 1} more reports</Badge>
              )}
            </div>
          </div>

          {report.aiAnalysis && (
            <div>
              <h4 className="text-xs font-medium text-ink-3 mb-2 flex items-center gap-1">
                <Eye className="w-3 h-3" />
                Sai Analysis
              </h4>
              <p className="mb-2 text-[11px] text-ink-3">AI-estimated / assistive only</p>
              <div className="bg-field rounded-control p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-ink-3">Toxicity</span>
                  <Badge className={cn('text-xs', getToxicityColor(report.aiAnalysis.toxicityScore))}>
                    {(report.aiAnalysis.toxicityScore * 100).toFixed(0)}%
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-1">
                  {report.aiAnalysis.categories.map((cat) => (
                    <Badge key={cat} variant="outline" className="text-xs border-line">
                      {cat}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>
          )}

          {report.similarReports.length > 0 && (
            <div>
              <h4 className="text-xs font-medium text-ink-3 mb-2">Similar Cases</h4>
              <div className="space-y-2">
                {report.similarReports.slice(0, 3).map((similar) => (
                  <div
                    key={similar.id}
                    className="text-xs text-ink-3 flex items-center gap-2"
                  >
                    <span>•</span>
                    <span>{similar.category}</span>
                    <Badge
                      variant="outline"
                      className={cn(
                        'text-xs',
                        similar.status === 'RESOLVED' && 'border-green-500/30 text-green-400',
                        similar.status === 'DISMISSED' && 'border-line'
                      )}
                    >
                      {similar.status}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="bg-surface border-line lg:col-span-1">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <User className="w-4 h-4" />
            User Profile: {userProfile.name || 'Unknown'}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-field rounded-control p-3">
              <div className="flex items-center gap-1.5 text-xs text-ink-3 mb-1">
                <Calendar className="w-3 h-3" />
                Account Age
              </div>
              <p className="text-sm font-medium text-ink">
                <TimeAgo date={userProfile.createdAt} />
              </p>
            </div>
            <div className="bg-field rounded-control p-3">
              <div className="flex items-center gap-1.5 text-xs text-ink-3 mb-1">
                <Shield className="w-3 h-3" />
                Trust Score
              </div>
              <p className={cn('text-sm font-medium', getTrustScoreColor(userProfile.trustScore))}>
                {userProfile.trustScore}/100
              </p>
            </div>
          </div>

          {userProfile.violationHistory.length > 0 && (
            <div>
              <h4 className="text-xs font-medium text-ink-3 mb-2 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" />
                Violation History ({userProfile.violationHistory.length} previous)
              </h4>
              <div className="space-y-2">
                {userProfile.violationHistory.slice(0, 3).map((violation) => (
                  <div
                    key={violation.id}
                    className="bg-red-500/5 border border-red-500/20 rounded-control p-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-red-400">{violation.action}</span>
                      <span className="text-xs text-ink-3">
                        <TimeAgo date={violation.createdAt} />
                      </span>
                    </div>
                    <p className="text-xs text-ink-3 mt-0.5">{violation.reason}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Separator className="bg-line" />

          <div className="space-y-2">
            {actionButtons.map((action) => {
              const Icon = action.icon;
              return (
                <Button variant="outline"
                  key={action.key}
                  className={cn(
                    'w-full justify-start text-xs h-auto py-2',
                    selectedAction === action.key && 'ring-2 ring-brand'
                  )}
                  onClick={() => {
                    setSelectedAction(action.key);
                    onAction(action.key);
                  }}
                  disabled={isLoading}
                >
                  <Icon className="w-3.5 h-3.5 mr-2" />
                  <span className="flex-1 text-left">{action.label}</span>
                  <kbd className="ml-auto text-xs bg-background/50 px-1.5 py-0.5 rounded border border-line">
                    {action.shortcut}
                  </kbd>
                </Button>
              );
            })}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
