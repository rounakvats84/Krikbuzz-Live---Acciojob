import { useEffect, useId, useState } from 'react';

interface BatterClipProps {
  compact?: boolean;
  videoSrc?: string;
}

const CONFIGURED_VIDEO_URL =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_BATTER_VIDEO_URL
    ? String(import.meta.env.VITE_BATTER_VIDEO_URL).trim()
    : '';

/**
 * 3.0s Looping Editorial Cover-Drive Batter Clip extracted from the Google Stitch design.
 * - Default: crisp architectural SVG + CSS 3.0s loop (`batSwing`, `ballFlight`, `impactRing`).
 * - Drop-in MP4 support: when `videoSrc` (or `VITE_BATTER_VIDEO_URL=/media/batter-loop.mp4`) is set,
 *   plays the looping muted MP4 and seamlessly falls back to the SVG animation on load error or
 *   when `prefers-reduced-motion: reduce` is active.
 */
export function BatterClip({ compact = false, videoSrc }: BatterClipProps) {
  const gradId = useId().replace(/:/g, '');
  const resolvedVideoSrc = videoSrc ?? (CONFIGURED_VIDEO_URL || null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const showVideo = Boolean(resolvedVideoSrc && !videoFailed && !reducedMotion);

  return (
    <div
      data-slot="batter-clip"
      className={`vermilion-clip-frame relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-[6px] bg-white/15 ${
        compact ? '' : 'min-h-[112px]'
      }`}
    >
      {showVideo && resolvedVideoSrc ? (
        <video
          src={resolvedVideoSrc}
          autoPlay
          loop
          muted
          playsInline
          onError={() => setVideoFailed(true)}
          aria-label="Looping 3-second batter cover-drive clip"
          className="h-full w-full object-cover"
        />
      ) : (
        <svg
          viewBox="0 0 240 135"
          className="h-full w-full"
          role="img"
          aria-label="Looping 3-second editorial line-art batter cover-drive animation"
        >
          <defs>
            <linearGradient id={`trail-${gradId}`} x1="1" y1="0.8" x2="0" y2="0.1">
              <stop offset="0%" stopColor="#E85A3C" stopOpacity="0.85" />
              <stop offset="52%" stopColor="#F28B6B" stopOpacity="0.4" />
              <stop offset="100%" stopColor="#F28B6B" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Radial architectural guide arcs & pitch lines */}
          <circle
            cx="132"
            cy="74"
            r={compact ? 46 : 56}
            fill="none"
            stroke="rgba(194,201,212,0.52)"
            strokeWidth={compact ? '0.9' : '0.8'}
          />
          {!compact && (
            <>
              <circle
                cx="132"
                cy="74"
                r="38"
                fill="none"
                stroke="rgba(232,90,60,0.18)"
                strokeWidth="0.8"
                strokeDasharray="3 3"
              />
              <line
                x1="44"
                y1="114"
                x2="86"
                y2="78"
                stroke="rgba(194,201,212,0.7)"
                strokeWidth="0.8"
                strokeDasharray="3 3"
              />
              <line
                x1="204"
                y1="114"
                x2="162"
                y2="78"
                stroke="rgba(194,201,212,0.7)"
                strokeWidth="0.8"
                strokeDasharray="3 3"
              />
            </>
          )}
          <line
            x1={compact ? '18' : '14'}
            y1="114"
            x2={compact ? '222' : '226'}
            y2="114"
            stroke="#C2C9D4"
            strokeWidth={compact ? '1.2' : '1'}
          />

          {/* Sweeping translucent sunset-vermilion ball trajectory trail */}
          <path
            d={compact ? 'M 102 74 Q 62 46 16 32' : 'M 102 74 Q 60 44 12 28'}
            fill="none"
            stroke={`url(#trail-${gradId})`}
            strokeWidth={compact ? '4' : '4.5'}
            strokeLinecap="round"
          />

          {/* Minimalist Stumps */}
          <g stroke="#525B6A" strokeWidth={compact ? '1.4' : '1.25'} strokeLinecap="round">
            <line x1="168" y1="74" x2="168" y2="114" />
            <line x1="174" y1="74" x2="174" y2="114" />
            <line x1="180" y1="74" x2="180" y2="114" />
            {!compact && <line x1="167" y1="74" x2="181" y2="74" />}
          </g>

          {/* Athletic Curved Line-Art Batter Mid-Cover-Drive */}
          <g
            fill="none"
            stroke="#161A20"
            strokeWidth={compact ? '1.8' : '1.6'}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {/* Helmeted head leaning into the drive */}
            <path
              d="M 129 36 C 129 31 136 31 137 36 C 138 40 134 43 129 42 Z"
              fill="rgba(22,26,32,0.08)"
            />
            {!compact && <path d="M 128 38 L 123 39" />}
            {/* Angled athletic torso */}
            <path
              d="M 131 44 C 124 52 121 63 123 73 L 136 73 C 139 62 138 51 134 44 Z"
              fill="rgba(22,26,32,0.08)"
            />
            {/* Bent front knee & pad */}
            <path d="M 125 73 L 114 91 L 112 114" />
            {!compact && (
              <path
                d="M 111 91 L 116 91 L 115 113 L 110 113 Z"
                fill="rgba(22,26,32,0.06)"
                strokeWidth="1"
              />
            )}
            {/* Extended back leg */}
            <path d="M 135 73 L 148 93 L 156 114" />
            {/* Arms & Bat Swing Arc */}
            <g className="animate-bat">
              <path d="M 131 49 L 118 62 L 106 72" />
              <path
                d="M 106 72 L 88 94 L 93 97 L 110 75 Z"
                fill="#E85A3C"
                stroke="#E85A3C"
                strokeWidth="1.2"
              />
            </g>
          </g>

          {/* Impact Halo & Animated Ball */}
          {!compact && (
            <circle
              cx="102"
              cy="74"
              r="9.5"
              fill="none"
              stroke="#E85A3C"
              strokeWidth="1.2"
              className="animate-impact"
            />
          )}
          <circle
            cx="102"
            cy="74"
            r={compact ? '4.2' : '3.6'}
            fill="#E85A3C"
            className="animate-ball"
          />
        </svg>
      )}

      {!compact && (
        <>
          <div className="pointer-events-none absolute left-2 top-1.5 flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-sunset-vermilion" />
            <span className="font-mono text-[10px] tracking-tight text-muted-meta">
              CLIP · 3.0s LOOP
            </span>
          </div>
          <span className="pointer-events-none absolute bottom-1 right-2 font-mono text-[10px] font-bold tracking-wide text-vermilion-deep">
            COVER DRIVE
          </span>
        </>
      )}
    </div>
  );
}
