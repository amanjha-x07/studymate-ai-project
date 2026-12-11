import React, { useId } from 'react';

interface StudyMateLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<StudyMateLogoProps['size']>, string> = {
  xs: 'h-7 w-7 rounded-lg',
  sm: 'h-8 w-8 rounded-lg',
  md: 'h-10 w-10 rounded-xl',
  lg: 'h-12 w-12 rounded-2xl',
};

export const StudyMateLogo: React.FC<StudyMateLogoProps> = ({
  size = 'sm',
  className = '',
}) => {
  const gradId = useId();

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden shadow-xs ${SIZE_CLASSES[size]} ${className}`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-full w-full"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2563EB" />
            <stop offset="100%" stopColor="#7C3AED" />
          </linearGradient>
        </defs>
        <rect width="40" height="40" rx="10" fill={`url(#${gradId})`} />
        {/* Open book left & right pages */}
        <path
          d="M10.5 14.5C10.5 13.3954 11.3954 12.5 12.5 12.5H17.5C18.8807 12.5 20 13.6193 20 15V28C18.6 27.1 16.9 26.6 15 26.6H12.5C11.3954 26.6 10.5 25.7046 10.5 24.6V14.5Z"
          fill="#FFFFFF"
          fillOpacity="0.96"
        />
        <path
          d="M29.5 14.5C29.5 13.3954 28.6046 12.5 27.5 12.5H22.5C21.1193 12.5 20 13.6193 20 15V28C21.4 27.1 23.1 26.6 25 26.6H27.5C28.6046 26.6 29.5 25.7046 29.5 24.6V14.5Z"
          fill="#FFFFFF"
          fillOpacity="0.86"
        />
        {/* Crisp AI spark */}
        <path
          d="M20 7.2L21.05 9.65L23.5 10.7L21.05 11.75L20 14.2L18.95 11.75L16.5 10.7L18.95 9.65L20 7.2Z"
          fill="#FFFFFF"
        />
      </svg>
    </span>
  );
};
