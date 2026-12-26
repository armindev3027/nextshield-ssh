import React, { useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { twMerge } from 'tailwind-merge';

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  wrapperClassName?: string;
}

interface OptionEntry {
  value: string;
  label: string;
}

function extractText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function collectOptions(children: React.ReactNode, out: OptionEntry[] = []): OptionEntry[] {
  React.Children.forEach(children, child => {
    if (!React.isValidElement<{ value?: string | number | readonly string[]; children?: React.ReactNode }>(child)) {
      return;
    }
    if (child.type === 'option') {
      const label = extractText(child.props.children);
      const val =
        child.props.value !== undefined
          ? String(child.props.value)
          : label;
      out.push({ value: val, label });
    } else if (child.props.children) {
      collectOptions(child.props.children, out);
    }
  });
  return out;
}

/**
 * Unified, RTL-safe accessible <Select> built over a real native <select>.
 * The native control stays interactive (keyboard, mobile OS picker, screen readers,
 * form submission, <label htmlFor>, Playwright selectOption) while a flexbox display
 * layer guarantees pixel-perfect vertical text centering and a single crisp chevron
 * across Chromium/Firefox/Safari and Persian Vazirmatn typography.
 */
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, wrapperClassName, children, value, defaultValue, onChange, disabled, ...props },
  ref
) {
  const [uncontrolledValue, setUncontrolledValue] = useState<string>(
    defaultValue !== undefined ? String(defaultValue) : ''
  );

  const options = useMemo(() => collectOptions(children), [children]);
  const currentValue = value !== undefined ? String(value) : uncontrolledValue;
  const selectedLabel = useMemo(() => {
    const match = options.find(opt => opt.value === currentValue);
    return match ? match.label : options[0]?.label ?? '';
  }, [options, currentValue]);

  const handleChange: React.ChangeEventHandler<HTMLSelectElement> = e => {
    if (value === undefined) {
      setUncontrolledValue(e.target.value);
    }
    onChange?.(e);
  };

  return (
    <div className={twMerge('relative inline-flex items-center', wrapperClassName)}>
      <select
        ref={ref}
        {...props}
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        onChange={handleChange}
        className="peer absolute inset-0 z-10 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
      >
        {children}
      </select>
      <div
        aria-hidden="true"
        className={twMerge(
          'pointer-events-none w-full flex items-center justify-between gap-2 ps-3 pe-2.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg text-sm text-zinc-900 dark:text-zinc-100 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-500/40 peer-hover:border-zinc-300 dark:peer-hover:border-zinc-700 peer-disabled:opacity-60',
          className
        )}
      >
        <span className="truncate min-w-0">{selectedLabel}</span>
        <ChevronDown className="w-4 h-4 text-zinc-400 shrink-0" />
      </div>
    </div>
  );
});
