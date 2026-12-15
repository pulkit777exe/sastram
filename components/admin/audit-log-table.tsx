'use client';

import { Badge } from '@/components/ui/badge';
import TimeAgo from '@/components/ui/TimeAgo';
import { cn } from '@/lib/utils/cn';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface AuditLogEntry {
  id: string;
  timestamp: Date;
  action: string;
  target: string;
  category: string;
  performedBy: string;
}

interface AuditLogTableProps {
  entries: AuditLogEntry[];
}

const actionColors: Record<string, string> = {
  MESSAGE_DELETED: 'bg-red-500/20 text-red-700 dark:text-red-300',
  USER_BANNED: 'bg-red-500/20 text-red-700 dark:text-red-300',
  USER_WARNED: 'bg-orange-500/20 text-orange-800 dark:text-orange-300',
  USER_SUSPENDED: 'bg-orange-500/20 text-orange-800 dark:text-orange-300',
  REPORT_RESOLVED: 'bg-green-500/20 text-green-800 dark:text-green-300',
  REPORT_DISMISSED: 'bg-muted text-muted-foreground',
  APPEAL_APPROVED: 'bg-green-500/20 text-green-800 dark:text-green-300',
  APPEAL_DENIED: 'bg-red-500/20 text-red-700 dark:text-red-300',
};

export function AuditLogTable({ entries }: AuditLogTableProps) {
  if (entries.length === 0) {
    return (
      <div className="text-center py-8 text-muted-foreground">No recent moderation actions</div>
    );
  }

  return (
    <div className="rounded-control border border-line overflow-hidden">
      <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="border-line hover:bg-transparent">
            <TableHead className="text-muted-foreground">Time</TableHead>
            <TableHead className="text-muted-foreground">Action</TableHead>
            <TableHead className="text-muted-foreground">Category</TableHead>
            <TableHead className="text-muted-foreground">Target</TableHead>
            <TableHead className="text-muted-foreground">Performed By</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((entry) => (
            <TableRow key={entry.id} className="border-line">
              <TableCell className="text-sm text-muted-foreground">
                <TimeAgo date={entry.timestamp} />
              </TableCell>
              <TableCell>
                <Badge
                  className={cn(
                    'text-xs',
                    actionColors[entry.action] || 'bg-muted text-muted-foreground'
                  )}
                >
                  {entry.action.replace(/_/g, ' ')}
                </Badge>
              </TableCell>
              <TableCell className="text-sm text-foreground">{entry.category}</TableCell>
              <TableCell className="text-sm text-foreground">{entry.target}</TableCell>
              <TableCell className="text-sm text-muted-foreground">{entry.performedBy}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      </div>
    </div>
  );
}
