'use client';

import { useState } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Search } from 'lucide-react';
import TimeAgo from '@/components/ui/TimeAgo';
import { cn } from '@/lib/utils/cn';
import { Button } from '@/components/ui/button';

export interface BannedUser {
  id: string;
  user: {
    id: string;
    name: string | null;
    email: string;
    image: string | null;
    status: string;
  } | null;
  bannedBy: {
    name: string | null;
  } | null;
  reason: string;
  status: 'BANNED' | 'SUSPENDED';
  createdAt: Date;
  expiresAt: Date | null;
  isActive: boolean;
}

interface BannedUsersListProps {
  bans: BannedUser[];
}

export function BannedUsersList({ bans }: BannedUsersListProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [filter, setFilter] = useState('all');

  const MS_PER_DAY = 1000 * 60 * 60 * 24;

  function getDaysRemaining(expiresAt: Date): number {
    const diffMs = new Date(expiresAt).getTime() - new Date().getTime();
    return Math.ceil(diffMs / MS_PER_DAY);
  }

  function matchesFilterType(ban: BannedUser, currentFilter: string): boolean {
    if (currentFilter === 'all') return true;
    if (currentFilter === 'permanent') return !ban.expiresAt;
    if (currentFilter === 'temporary') return !!ban.expiresAt;
    return true;
  }

  function getBanBadgeClass(expiresAt: Date | null): string {
    if (!expiresAt) return 'bg-red-500/10 text-red-500 border-red-500/20';
    return 'bg-orange-500/10 text-orange-500 border-orange-500/20';
  }

  function getBanLabel(expiresAt: Date | null): string {
    if (!expiresAt) return 'Permanent';
    return `Temporary (${getDaysRemaining(expiresAt)} days)`;
  }

  const filteredBans = bans.filter((ban) => {
    const matchesSearch =
      (ban.user?.name?.toLowerCase() || '').includes(searchTerm.toLowerCase()) ||
      ban.reason.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesFilter = matchesFilterType(ban, filter);

    return matchesSearch && matchesFilter;
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-4 justify-between items-center">
        <div className="relative w-full sm:w-75">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search user or reason"
            aria-label="Search banned users"
            className="pl-9 bg-muted border-line"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <span className="text-sm text-muted-foreground whitespace-nowrap">Filter:</span>
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger className="w-32 h-9 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Bans</SelectItem>
              <SelectItem value="permanent">Permanent</SelectItem>
              <SelectItem value="temporary">Temporary</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="rounded-control border border-line overflow-hidden bg-surface">
        <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 border-line hover:bg-muted/50">
              <TableHead>User</TableHead>
              <TableHead>Ban Date</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Banned By</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="sticky right-0 bg-muted/50 z-10 text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredBans.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                  No banned users found
                </TableCell>
              </TableRow>
            ) : (
              filteredBans.map((ban) => (
                <TableRow key={ban.id} className="border-line">
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Avatar className="h-8 w-8">
                        <AvatarImage src={ban.user?.image || undefined} />
                        <AvatarFallback>{ban.user?.name?.charAt(0) || 'U'}</AvatarFallback>
                      </Avatar>
                      <div>
                        <p className="text-sm font-medium text-foreground">
                          {ban.user?.name || 'Unknown'}
                        </p>
                        <p className="text-xs text-muted-foreground line-clamp-1">
                          {ban.user?.email}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    <TimeAgo date={ban.createdAt} />
                  </TableCell>
                  <TableCell className="text-sm">{ban.reason}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {ban.bannedBy?.name || 'System'}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn('text-xs font-normal', getBanBadgeClass(ban.expiresAt))}
                    >
                      {getBanLabel(ban.expiresAt)}
                    </Badge>
                  </TableCell>
                  <TableCell className="sticky right-0 bg-surface z-10 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <Button type="button" variant="ghost"
                        className="h-8 px-2 text-xs text-brand hover:text-brand hover:bg-brand/10"
                      >
                        [View Appeal]
                      </Button>
                      <Button type="button" variant="ghost"
                        className="h-8 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                      >
                        [Unban]
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        </div>
      </div>
    </div>
  );
}
