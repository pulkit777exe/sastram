'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTheme } from 'next-themes';

const emptySubscribe = () => () => {};

export function ThemeVideo({ className }: { className?: string }) {
  // resolvedTheme (not theme) so users on `system` with a dark OS preference
  // get the dark assets. Gate on `mounted` so the server-rendered poster
  // matches the client's first render — next-themes resolves the theme from
  // localStorage on the client only, and branching on it during hydration
  // caused a poster attribute mismatch for dark-mode users.
  const { resolvedTheme } = useTheme();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const isDark = mounted && resolvedTheme === 'dark';
  const videoSrc = isDark ? '/sastram-video-dark.mp4' : '/sastram-video-light.mp4';
  const posterSrc = isDark ? '/sastram-image-dark.png' : '/sastram-image-light.png';
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={className}>
      <div className="relative rounded-card border border-line bg-background overflow-hidden shadow-linear-xl">
        <video
          ref={videoRef}
          controls
          muted
          playsInline
          preload="none"
          src={isVisible ? videoSrc : undefined}
          className="w-full h-auto"
          poster={posterSrc}
          aria-label="Sastram product demo"
        />
      </div>
    </div>
  );
}
