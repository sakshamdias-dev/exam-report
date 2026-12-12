import React, { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { resolveBrandLogoUrl } from '../lib/branding.ts';
import type { InstitutionBranding } from '../types.ts';

interface BrandLogoProps {
  branding?: Partial<InstitutionBranding> | null;
  sizeClass?: string;
  fallbackBg?: string;
  fallbackColor?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  branding,
  sizeClass = 'w-8 h-8',
  fallbackBg = 'var(--ec-primary)',
  fallbackColor = 'var(--ec-on-primary)',
}) => {
  const primarySrc = resolveBrandLogoUrl(branding);
  const proxySrc = branding?.logo_file_id
    ? `/api/branding/asset/${encodeURIComponent(branding.logo_file_id)}`
    : null;

  const [src, setSrc] = useState<string | null>(primarySrc);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(primarySrc);
    setFailed(false);
  }, [primarySrc]);

  if (!src || failed) {
    return (
      <div
        className={`${sizeClass} rounded-lg flex items-center justify-center shrink-0`}
        style={{ backgroundColor: fallbackBg, color: fallbackColor }}
      >
        <ShieldCheck className="w-4 h-4" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={branding?.name ? `${branding.name} logo` : 'Examination Centre logo'}
      referrerPolicy="no-referrer"
      onError={() => {
        if (proxySrc && src !== proxySrc) {
          setSrc(proxySrc);
        } else {
          setFailed(true);
        }
      }}
      className={`${sizeClass} rounded-lg object-contain bg-white border border-slate-200/80 p-0.5 shrink-0`}
    />
  );
};
