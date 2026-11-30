import React, { useId, useState } from 'react';
import emblemImg from '../assets/images/neoscope_neon_emblem_1795867983217.jpg';

export interface NeoScopeLogoProps {
  variant?: 'mini' | 'sidebar' | 'hero';
  className?: string;
}

/**
 * Fallback crisp vector emblem if image fails to load:
 * Neon emerald Bull (#34d399) vs neon coral-red Bear (#f87171)
 * framing 3D Japanese candlesticks on obsidian slate.
 */
const NeoScopeVectorFallback: React.FC<{ variant: 'mini' | 'sidebar' | 'hero'; className?: string }> = ({
  variant,
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const idBg = `ns-bg-${uid}`;
  const isCompact = variant === 'mini' || variant === 'sidebar';

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 120 120"
      className={`ns-logo-svg ns-logo-${variant} ${className}`.trim()}
      role="img"
      aria-label="NeoScope Bull, Bear and Candlesticks logo"
    >
      <defs>
        <radialGradient id={idBg} cx="50%" cy="46%" r="65%">
          <stop offset="0%" stopColor="#16233d" />
          <stop offset="65%" stopColor="#09101f" />
          <stop offset="100%" stopColor="#04070e" />
        </radialGradient>
      </defs>
      <rect width="120" height="120" rx={isCompact ? '20' : '16'} fill={`url(#${idBg})`} />
      {/* Bull silhouette left (#34d399) */}
      <path
        d="M14 68 L30 40 L46 46 L48 64 L38 86 L20 82 Z"
        fill="#10b981"
        fillOpacity="0.28"
        stroke="#34d399"
        strokeWidth={isCompact ? '3' : '2.2'}
        strokeLinejoin="round"
      />
      <path d="M32 41 Q38 24 52 20 Q44 31 42 44 Z" fill="#34d399" />
      {/* Bear silhouette right (#f87171) */}
      <path
        d="M106 68 L90 40 L74 46 L72 64 L82 86 L100 82 Z"
        fill="#ef4444"
        fillOpacity="0.28"
        stroke="#f87171"
        strokeWidth={isCompact ? '3' : '2.2'}
        strokeLinejoin="round"
      />
      <polygon points="82,42 89,30 95,41" fill="#f87171" />
      {/* Central Japanese Candlesticks */}
      <line x1="53" y1="24" x2="53" y2="92" stroke="#34d399" strokeWidth="3" strokeLinecap="round" />
      <rect x="48" y="36" width="10" height="40" rx="2" fill="#34d399" />
      <line x1="67" y1="30" x2="67" y2="96" stroke="#f87171" strokeWidth="3" strokeLinecap="round" />
      <rect x="62" y="44" width="10" height="36" rx="2" fill="#f87171" />
    </svg>
  );
};

/**
 * High-detail stylized Bull (#34d399) + Bear (#f87171) + 3D Japanese Candlesticks emblem
 * housed inside a 3D beveled obsidian badge, with SVG vector fallback.
 */
export const NeoScopeLogo: React.FC<NeoScopeLogoProps> = ({
  variant = 'sidebar',
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return <NeoScopeVectorFallback variant={variant} className={className} />;
  }

  return (
    <span className={`ns-logo-badge ns-logo-${variant} ${className}`.trim()}>
      <img
        src={emblemImg}
        alt="NeoScope Bull Bear Candlesticks Logo"
        className="ns-logo-img"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
      />
    </span>
  );
};

export interface NeoScopeWordmarkProps {
  variant?: 'sidebar' | 'hero' | 'strip';
  className?: string;
}

/**
 * Layered Neon-Tech wordmark preserving the literal "NEOSCOPE" brand name
 * with 3D specular depth, emerald-to-cyan gradient, and reticle-framed "O".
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
