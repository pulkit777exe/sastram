'use client';

import { FileIcon, Download, Play, Pause, Volume2, VolumeX } from 'lucide-react';
import Image from 'next/image';
import { Button } from '@/components/ui/button';
import type { Attachment } from '@/lib/types/index';
import React, { useRef, useState } from 'react';

interface AttachmentItemProps {
  file: Attachment;
}

const BYTES_PER_MB = 1024 * 1024;

function isImageType(type: string | undefined): boolean {
  if (!type) return false;
  if (type === 'IMAGE' || type === 'GIF') return true;
  return type.startsWith('image/');
}

function isVideoType(type: string | undefined): boolean {
  if (!type) return false;
  if (type === 'VIDEO') return true;
  return type.startsWith('video/');
}

export const AttachmentItem = React.memo(function AttachmentItem({ file }: AttachmentItemProps) {
  const isImage = isImageType(file.type);
  const isVideo = isVideoType(file.type);

  if (isImage) {
    return (
       <div className="relative group animate-in fade-in duration-200 overflow-hidden rounded-control border border-line/50 bg-surface max-w-65 transition-all duration-300 hover:shadow-card hover:border-line">
        <Image
          src={file.url}
          alt={file.name || 'attachment'}
          width={260}
          height={180}
          className="w-full h-auto max-h-45 object-cover transition-transform duration-500 ease-out group-hover:scale-102"
        />
        {file.name && (
          <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-ink/60 to-transparent p-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
            <p className="text-xs text-background truncate font-medium">{file.name}</p>
          </div>
        )}
      </div>
    );
  }

  if (isVideo) {
    return <VideoPlayer file={file} />;
  }

  return (
    <div className="flex animate-in fade-in duration-200 items-center gap-3 rounded-control border border-line/60 bg-surface p-2.5 transition-all duration-200 hover:border-line hover:shadow-card group max-w-70">
      <div className="p-2 rounded-control border border-line/50 bg-field text-ink-3 shadow-card transition-transform duration-200 group-hover:scale-105">
        <FileIcon size={16} className="text-ink opacity-80" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-xs font-semibold text-ink truncate">{file.name || 'File Attachment'}</p>
        <p className="text-xs text-ink-3 font-mono uppercase tracking-wider mt-0.5">
          {file.type?.split('/').pop()?.toUpperCase() || 'FILE'}
          {file.size ? ` • ${(Number(file.size) / BYTES_PER_MB).toFixed(1)} MB` : ''}
        </p>
      </div>
      <a
        href={file.url}
        download={file.name || 'attachment'}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Download ${file.name || 'file'}`}
        className="p-1.5 rounded-full transition-all duration-200 opacity-60 hover:opacity-100 hover:bg-field text-ink border border-transparent hover:border-line"
        title="Download file"
      >
        <Download size={14} />
      </a>
    </div>
  );
});

function VideoPlayer({ file }: { file: Attachment }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (isPlaying) {
      video.pause();
      setIsPlaying(false);
      return;
    }
    video.play().then(() => setIsPlaying(true)).catch(() => {
      // Autoplay may be blocked by the browser — not an error to surface to the user.
    });
  };

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!videoRef.current) return;
    videoRef.current.muted = !isMuted;
    setIsMuted(!isMuted);
  };

  return (
    <div className="relative group animate-in fade-in duration-200 overflow-hidden rounded-control border border-line/50 bg-surface max-w-80 aspect-video">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- user-uploaded attachment: no caption track exists for arbitrary uploads; playback/mute controls below are labelled buttons. */}
      <video
        ref={videoRef}
        src={file.url}
        preload="metadata"
        loop
        aria-label={file.name || 'Video attachment'}
        className="w-full h-full object-cover"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />
      
      {/* Overlay controls */}
      <div className="absolute inset-0 bg-foreground/10 opacity-100 group-hover:opacity-100 transition-opacity duration-200 flex flex-col justify-between p-2">
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="icon"
            aria-label={isMuted ? 'Unmute video' : 'Mute video'}
            onClick={toggleMute}
            className="p-1.5 rounded-full bg-foreground/20 text-white hover:bg-foreground/30"
          >
            {isMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
          </Button>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs text-white/90 font-medium truncate max-w-50 drop-shadow-sm">
            {file.name || 'Video'}
          </span>
          <Button
            type="button"
            size="icon"
            aria-label={isPlaying ? 'Pause video' : 'Play video'}
            onClick={togglePlay}
            className="p-2 rounded-full bg-brand text-primary-foreground shadow-card hover:scale-105 transition-transform"
          >
            {isPlaying ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
          </Button>
        </div>
      </div>
    </div>
  );
}
