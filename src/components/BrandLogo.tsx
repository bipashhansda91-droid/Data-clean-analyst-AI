import React, { useId } from 'react';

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
  const uid = useId().replace(/:/g, '');
  const bgId = `sdcBg-${uid}`;
  const topDiscId = `sdcTop-${uid}`;
  const midLayerId = `sdcMid-${uid}`;
  const botLayerId = `sdcBot-${uid}`;
  const orbitId = `sdcOrbit-${uid}`;

  const iconDims =
    size === 'lg' ? 'w-12 h-12' : size === 'sm' ? 'w-8 h-8' : 'w-10 h-10';
  const titleSize =
    size === 'lg'
      ? 'text-2xl sm:text-3xl'
      : size === 'sm'
        ? 'text-[15px]'
        : 'text-lg';

  return (
    <div className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      {/* Official Smart DataClean AI Square App Mark: Layered Blue-Cyan-Purple AI Database + Cleaning Sparkle */}
      <svg
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`${iconDims} shrink-0 rounded-xl shadow-sm shadow-blue-950/25`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={bgId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#071538" />
            <stop offset="55%" stopColor="#142d72" />
            <stop offset="100%" stopColor="#3149d8" />
          </linearGradient>
          <linearGradient id={topDiscId} x1="16" y1="14" x2="46" y2="26" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#60A5FA" />
            <stop offset="55%" stopColor="#3B82F6" />
            <stop offset="100%" stopColor="#6366F1" />
          </linearGradient>
          <linearGradient id={midLayerId} x1="15" y1="24" x2="47" y2="40" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#22D3EE" />
            <stop offset="55%" stopColor="#38BDF8" />
            <stop offset="100%" stopColor="#2563EB" />
          </linearGradient>
          <linearGradient id={botLayerId} x1="15" y1="36" x2="47" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6366F1" />
            <stop offset="55%" stopColor="#7C3AED" />
            <stop offset="100%" stopColor="#4F46E5" />
          </linearGradient>
          <linearGradient id={orbitId} x1="12" y1="46" x2="54" y2="18" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.25" />
            <stop offset="55%" stopColor="#67E8F9" />
            <stop offset="100%" stopColor="#F0F9FF" />
          </linearGradient>
        </defs>

        <rect width="64" height="64" rx="16" fill={`url(#${bgId})`} />

        {/* Bottom Violet-Indigo Layer */}
        <path
          d="M16 37.5V44.5C16 48.1 22.7 51 31 51C39.3 51 46 48.1 46 44.5V37.5C46 41.1 39.3 44 31 44C22.7 44 16 41.1 16 37.5Z"
          fill={`url(#${botLayerId})`}
        />
        {/* Middle Cyan-Blue Layer */}
        <path
          d="M16 28V35C16 38.6 22.7 41.5 31 41.5C39.3 41.5 46 38.6 46 35V28C46 31.6 39.3 34.5 31 34.5C22.7 34.5 16 31.6 16 28Z"
          fill={`url(#${midLayerId})`}
        />
        {/* Top Royal-Blue Layer */}
        <path
          d="M16 19.5V25.5C16 29.1 22.7 32 31 32C39.3 32 46 29.1 46 25.5V19.5"
          fill="#2563EB"
        />
        <ellipse cx="31" cy="19.5" rx="15" ry="5.8" fill={`url(#${topDiscId})`} />
        <ellipse cx="31" cy="19.5" rx="11.2" ry="3.4" fill="#DBEAFE" fillOpacity="0.38" />

        {/* Crisp Rim Highlights */}
        <path
          d="M16 26.5C16 29.9 22.7 32.7 31 32.7C39.3 32.7 46 29.9 46 26.5"
          stroke="#BAE6FD"
          strokeWidth="1.25"
          strokeOpacity="0.72"
        />
        <path
          d="M16 36C16 39.4 22.7 42.2 31 42.2C39.3 42.2 46 39.4 46 36"
          stroke="#C4B5FD"
          strokeWidth="1.25"
          strokeOpacity="0.72"
        />

        {/* Sweeping AI Orbit */}
        <path
          d="M14 40.5C11.5 46 21 51.5 35.5 46.5C47 42.5 53.5 31.5 51.5 22.5C50.2 17 45.2 14.5 39 14.5"
          stroke={`url(#${orbitId})`}
          strokeWidth="2.1"
          strokeLinecap="round"
        />

        {/* Luminous 4-Point AI Cleaning Sparkle */}
        <path
          d="M47 26L49.1 31.9L55 34L49.1 36.1L47 42L44.9 36.1L39 34L44.9 31.9L47 26Z"
          fill="#F0F9FF"
        />
        <circle cx="47" cy="34" r="2.2" fill="#38BDF8" />
      </svg>

      {!iconOnly && (
        <div className="min-w-0">
          <span
            className={`font-display font-extrabold tracking-tight leading-tight whitespace-nowrap block ${titleSize} ${
              variant === 'dark' ? 'text-white' : 'text-slate-900'
            }`}
          >
            Data clean{' '}
            <span
              className={
                variant === 'dark'
                  ? 'bg-gradient-to-r from-cyan-300 via-sky-300 to-violet-300 bg-clip-text text-transparent'
                  : 'bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 bg-clip-text text-transparent'
              }
            >
              AI
            </span>
          </span>
          {showTagline && (
            <span
              className={`block text-xs mt-0.5 truncate ${
                variant === 'dark' ? 'text-blue-200/75' : 'text-slate-500'
              }`}
            >
              AI-Powered Data Cleaning Platform
            </span>
          )}
        </div>
      )}
    </div>
  );
}
