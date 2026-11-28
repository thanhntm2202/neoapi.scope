import React, { useId } from 'react';

export interface NeoScopeLogoProps {
  variant?: 'mini' | 'sidebar' | 'hero';
  className?: string;
}

/**
 * Custom geometric fintech SVG crest:
 * Low-poly Neon Bull (emerald, left) vs Low-poly Neon Bear (crimson, right)
 * framing rising/falling Japanese candlesticks and a central confluence spark.
 * Uses React useId() for all <defs> IDs to prevent cross-instance gradient/filter collisions.
 */
export const NeoScopeLogo: React.FC<NeoScopeLogoProps> = ({
  variant = 'sidebar',
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const idBg = `ns-bg-${uid}`;
  const idGlowGreen = `ns-gg-${uid}`;
  const idGlowRed = `ns-gr-${uid}`;
  const idBull1 = `ns-b1-${uid}`;
  const idBull2 = `ns-b2-${uid}`;
  const idBullGlass = `ns-bg1-${uid}`;
  const idBear1 = `ns-r1-${uid}`;
  const idBear2 = `ns-r2-${uid}`;
  const idBearGlass = `ns-rg1-${uid}`;
  const idGrid = `ns-grid-${uid}`;

  const isCompact = variant === 'mini' || variant === 'sidebar';
  const polyStrokeWidth = isCompact ? 5.2 : 2.2;
  const candleStrokeWidth = isCompact ? 5.6 : 2.6;
  const artTransform = isCompact
    ? 'translate(500 288) scale(1.26) translate(-500 -288)'
    : 'translate(500 288) scale(1.15) translate(-500 -288)';

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1000 600"
      className={`ns-logo-svg ns-logo-${variant} ${className}`.trim()}
      role="img"
      aria-label="NeoScope Bull, Bear and Candlesticks logo"
    >
      <defs>
        <radialGradient id={idBg} cx="50%" cy="48%" r="68%">
          <stop offset="0%" stopColor="#132038" />
          <stop offset="55%" stopColor="#090f1d" />
          <stop offset="100%" stopColor="#04070d" />
        </radialGradient>

        <pattern id={idGrid} width="48" height="48" patternUnits="userSpaceOnUse">
          <path
            d="M 48 0 L 0 0 0 48"
            fill="none"
            stroke="#38bdf8"
            strokeOpacity={isCompact ? '0.04' : '0.06'}
            strokeWidth="1"
          />
        </pattern>

        <filter id={idGlowGreen} x="-35%" y="-35%" width="170%" height="170%">
          <feGaussianBlur stdDeviation={isCompact ? '10' : '8'} result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>

        <filter id={idGlowRed} x="-35%" y="-35%" width="170%" height="170%">
          <feGaussianBlur stdDeviation={isCompact ? '10' : '8'} result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>

        {/* Bull Emerald Fintech Gradients */}
        <linearGradient id={idBull1} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#34d399" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#064e3b" stopOpacity="0.98" />
        </linearGradient>
        <linearGradient id={idBull2} x1="100%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#10b981" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#022c22" stopOpacity="0.95" />
        </linearGradient>
        <linearGradient id={idBullGlass} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#6ee7b7" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#047857" stopOpacity="0.08" />
        </linearGradient>

        {/* Bear Neon Crimson Gradients */}
        <linearGradient id={idBear1} x1="100%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#f87171" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#7f1d1d" stopOpacity="0.98" />
        </linearGradient>
        <linearGradient id={idBear2} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#64748b" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#1e293b" stopOpacity="0.96" />
        </linearGradient>
        <linearGradient id={idBearGlass} x1="100%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#fca5a5" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#b91c1c" stopOpacity="0.08" />
        </linearGradient>
      </defs>

      {/* Deep obsidian slate canvas + subtle terminal grid */}
      <rect width="1000" height="600" rx={isCompact ? '84' : '44'} fill={`url(#${idBg})`} />
      <rect width="1000" height="600" rx={isCompact ? '84' : '44'} fill={`url(#${idGrid})`} />

      <g transform={artTransform}>
        {/* Ambient left/right energy horizon */}
        <ellipse cx="320" cy="300" rx="220" ry="160" fill="#10b981" fillOpacity="0.09" />
        <ellipse cx="680" cy="300" rx="220" ry="160" fill="#ef4444" fillOpacity="0.09" />

        {/* Center Japanese Candlesticks */}
        <g strokeWidth={candleStrokeWidth} strokeLinecap="round">
          {/* Candle 1 (Bearish) */}
          <line x1="415" y1="185" x2="415" y2="255" stroke="#ef4444" opacity="0.85" />
          <rect x="408" y="205" width="14" height="32" rx="2.5" fill="#ef4444" opacity="0.9" />

          {/* Candle 2 (Bullish) */}
          <line x1="445" y1="150" x2="445" y2="245" stroke="#10b981" filter={`url(#${idGlowGreen})`} />
          <rect x="437" y="170" width="16" height="55" rx="2.5" fill="#34d399" filter={`url(#${idGlowGreen})`} />

          {/* Candle 3 (Peak Bullish) */}
          <line x1="478" y1="114" x2="478" y2="236" stroke="#34d399" filter={`url(#${idGlowGreen})`} />
          <rect x="469" y="136" width="18" height="78" rx="3" fill="#6ee7b7" filter={`url(#${idGlowGreen})`} />

          {/* Candle 4 (Bearish Rejection) */}
          <line x1="512" y1="142" x2="512" y2="256" stroke="#ef4444" filter={`url(#${idGlowRed})`} />
          <rect x="503" y="164" width="18" height="66" rx="3" fill="#f87171" filter={`url(#${idGlowRed})`} />

          {/* Candle 5 (Bullish Recovery) */}
          <line x1="545" y1="155" x2="545" y2="240" stroke="#10b981" opacity="0.9" />
          <rect x="538" y="175" width="14" height="45" rx="2.5" fill="#34d399" opacity="0.9" />

          {/* Candle 6 (Bullish Continuation) */}
          <line x1="575" y1="175" x2="575" y2="245" stroke="#10b981" opacity="0.68" />
          <rect x="569" y="190" width="12" height="35" rx="2.5" fill="#10b981" opacity="0.78" />
        </g>

        {/* Layer 2: Low-Poly Bull Head (Left) */}
        <g stroke="#34d399" strokeWidth={polyStrokeWidth} strokeLinejoin="round">
          {/* Outer glassmorphism facets */}
          <polygon
            points="170,275 308,190 315,442"
            fill={`url(#${idBullGlass})`}
            filter={`url(#${idGlowGreen})`}
          />
          <polygon points="170,275 262,358 315,442" fill={`url(#${idBullGlass})`} />

          {/* Layered head planes */}
          <polygon points="272,245 365,220 385,295 315,322" fill={`url(#${idBull2})`} />
          <polygon points="365,220 436,260 446,336 385,295" fill={`url(#${idBull1})`} />
          <polygon points="315,322 385,295 430,368 344,394" fill={`url(#${idBull2})`} />
          <polygon points="385,295 446,336 430,368" fill={`url(#${idBull1})`} />

          {/* Upward piercing neon horns */}
          <path
            d="M352,226 Q374,160 448,138 Q406,182 390,236 Z"
            fill="#6ee7b7"
            filter={`url(#${idGlowGreen})`}
          />
          <path d="M384,236 Q426,204 472,210 Q435,232 414,252 Z" fill="#34d399" />

          {/* Glowing bull eye */}
          <polygon
            points="380,274 407,282 392,293"
            fill="#ffffff"
            filter={`url(#${idGlowGreen})`}
            stroke="none"
          />
        </g>

        {/* Layer 3: Low-Poly Bear Head (Right) */}
        <g stroke="#f87171" strokeWidth={polyStrokeWidth} strokeLinejoin="round">
          {/* Outer glassmorphism facets */}
          <polygon
            points="830,275 692,190 685,442"
            fill={`url(#${idBearGlass})`}
            filter={`url(#${idGlowRed})`}
          />
          <polygon points="830,275 738,358 685,442" fill={`url(#${idBearGlass})`} />

          {/* Bear ear */}
          <polygon
            points="645,215 670,182 696,210"
            fill={`url(#${idBear1})`}
            filter={`url(#${idGlowRed})`}
          />

          {/* Layered head planes */}
          <polygon points="696,210 738,276 660,316 635,244" fill={`url(#${idBear2})`} />
          <polygon points="635,244 660,316 584,310 564,264" fill={`url(#${idBear1})`} />
          <polygon points="660,316 728,358 655,398 594,356" fill={`url(#${idBear2})`} />
          <polygon points="584,310 660,316 594,356 558,330" fill={`url(#${idBear1})`} />

          {/* Glowing bear eye */}
          <polygon
            points="616,274 589,282 604,293"
            fill="#ffffff"
            filter={`url(#${idGlowRed})`}
            stroke="none"
          />
        </g>

        {/* Layer 4: Center confluence optical spark & scope reticle */}
        {!isCompact && (
          <g opacity="0.72" stroke="#38bdf8" strokeWidth="1.5" fill="none">
            <circle cx="478" cy="236" r="24" strokeDasharray="6 6" />
            <line x1="478" y1="202" x2="478" y2="216" />
            <line x1="478" y1="256" x2="478" y2="270" />
          </g>
        )}
        <circle
          cx="478"
          cy="236"
          r={isCompact ? '10' : '6'}
          fill="#ffffff"
          filter={`url(#${idGlowGreen})`}
        />
      </g>

      {/* Subtle corner HUD brackets on hero showcase */}
      {!isCompact && (
        <g stroke="#38bdf8" strokeOpacity="0.38" strokeWidth="2.5" fill="none">
          <path d="M 36 66 L 36 36 L 66 36" />
          <path d="M 934 36 L 964 36 L 964 66" />
          <path d="M 36 534 L 36 564 L 66 564" />
          <path d="M 934 564 L 964 564 L 964 534" />
        </g>
      )}
    </svg>
  );
};

export interface NeoScopeWordmarkProps {
  variant?: 'sidebar' | 'hero' | 'strip';
  className?: string;
}

/**
 * Avant-garde layered Neon-Tech wordmark preserving the literal "NEOSCOPE" brand name
 * with glyph-locked 3D depth, split cyber-emerald/cyan vs titanium gradient, and reticle-framed "O".
 */
export const NeoScopeWordmark: React.FC<NeoScopeWordmarkProps> = ({
  variant = 'sidebar',
  className = '',
}) => (
  <span
    className={`ns-wordmark ns-wordmark-${variant} ${className}`.trim()}
    aria-label="NEOSCOPE"
  >
    <span className="ns-wm-neo">NEO</span>
    <span className="ns-wm-split" aria-hidden="true" />
    <span className="ns-wm-scope">
      SC<span className="ns-wm-lens">O</span>PE
    </span>
  </span>
);
