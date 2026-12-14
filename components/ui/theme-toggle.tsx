'use client';

import * as React from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/utils/cn';

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    // Detect mount to avoid SSR hydration mismatch for theme-dependent markup.
    setMounted(true);
  }, []);

  if (!mounted) {
    return <div className={cn('w-14 h-8 rounded-full bg-muted border border-line', className)} />;
  }

  // resolvedTheme reflects the OS preference when theme === 'system';
  // using `theme` alone made the first click a no-op in that case.
  const isDark = (resolvedTheme ?? theme) === 'dark';

  function handleToggle() {
    if (isDark) setTheme('light');
    else setTheme('dark');
  }

  return (
    <button
      type="button"
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      onClick={handleToggle}
      className={cn(
        'relative flex w-14 h-8 shrink-0 rounded-full bg-muted border border-line p-1 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        className
      )}
    >
      <div className="flex justify-between items-center w-full px-1" aria-hidden="true">
        <Sun className="h-4 w-4 text-muted-foreground opacity-50" />
        <Moon className="h-4 w-4 text-muted-foreground opacity-50" />
      </div>
      <div
        className={cn(
          'absolute top-1 left-1 h-5.5 w-5.5 rounded-full bg-background shadow-sm transition-transform duration-300 flex items-center justify-center',
          isDark ? 'translate-x-6' : 'translate-x-0'
        )}
        aria-hidden="true"
      >
        {isDark ? <Moon className="h-3 w-3 text-foreground" /> : <Sun className="h-3 w-3 text-foreground" />}
      </div>
    </button>
  );
}
