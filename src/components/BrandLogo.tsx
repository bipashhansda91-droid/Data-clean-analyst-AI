import React from 'react';

export const BRAND_LOGO_LIGHT_SRC = '/assets/logo-transparent.png';
export const BRAND_LOGO_DARK_SRC = '/assets/logo-transparent-dark.png';
export const BRAND_LOGO_ICON_SRC = '/assets/logo-icon.png';

interface BrandLogoProps {
  variant?: 'dark' | 'light';
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
  iconOnly?: boolean;
  className?: string;
}

export function BrandLogo({
  variant = 'dark',
  size = 'md',
  showTagline = false,
  iconOnly = false,
  className = '',
}: BrandLogoProps) {
  const heightClass =
    size === 'lg' ? 'h-14 sm:h-16' : size === 'sm' ? 'h-9 sm:h-10' : 'h-12';
  const iconSquareClass =
    size === 'lg' ? 'w-12 h-12' : size === 'sm' ? 'w-9 h-9' : 'w-11 h-11';

  const logoSrc = iconOnly
    ? BRAND_LOGO_ICON_SRC
    : variant === 'dark'
      ? BRAND_LOGO_DARK_SRC
      : BRAND_LOGO_LIGHT_SRC;

  return (
    <div className={`inline-flex flex-col items-start min-w-0 ${className}`}>
      <img
        src={logoSrc}
        alt="Data Clean Analyst AI"
        className={
          iconOnly
            ? `${iconSquareClass} object-contain block select-none shrink-0`
            : `${heightClass} w-auto max-w-[205px] object-contain block select-none shrink-0`
        }
        decoding="async"
      />
      {showTagline && !iconOnly && (
        <span
          className={`block text-xs mt-1 truncate ${
            variant === 'dark' ? 'text-blue-200/75' : 'text-slate-500'
          }`}
        >
          AI-Powered Data Cleaning Platform
        </span>
      )}
    </div>
  );
}
