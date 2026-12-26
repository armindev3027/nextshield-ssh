import React from 'react';
import { twMerge } from 'tailwind-merge';

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  className?: string;
  key?: React.Key;
}

export function Card({ children, className = '', ...rest }: CardProps) {
  return (
    <div
      {...rest}
      className={twMerge('bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 shadow-xs', className)}
    >
      {children}
    </div>
  );
}

export function ProgressBar({
  label,
  value,
  max,
  unit = '',
  secondaryLabel,
}: {
  label: string;
  value: number;
  max: number;
  unit?: string;
  secondaryLabel?: string;
}) {
  const percentage = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const barColor =
    percentage >= 90 ? 'bg-rose-600' : percentage >= 75 ? 'bg-amber-500' : 'bg-emerald-600';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-zinc-600 dark:text-zinc-400">{label}</span>
        <span dir="ltr" className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
          {secondaryLabel || `${value}${unit} / ${max}${unit}`}
        </span>
      </div>
      <div className="h-1.5 w-full bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  );
}
