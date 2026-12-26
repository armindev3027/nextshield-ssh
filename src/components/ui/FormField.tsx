import React from 'react';
import { twMerge } from 'tailwind-merge';

interface FieldProps {
  htmlFor?: string;
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string;
  className?: string;
  children: React.ReactNode;
}

/**
 * Consistent form field wrapper: persistent label, concise hint, and inline error.
 * Hint/error ids are derived from htmlFor so controls can reference them for a11y.
 */
export function Field({ htmlFor, label, hint, error, className, children }: FieldProps) {
  const hintId = htmlFor ? `${htmlFor}-hint` : undefined;
  const errorId = htmlFor ? `${htmlFor}-error` : undefined;
  return (
    <div className={twMerge('space-y-1.5 min-w-0', className)}>
      <label
        htmlFor={htmlFor}
        className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block [overflow-wrap:anywhere]"
      >
        {label}
      </label>
      {children}
      {error ? (
        <p id={errorId} role="alert" className="text-xs leading-relaxed text-rose-600 dark:text-rose-400 [overflow-wrap:anywhere]">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 [overflow-wrap:anywhere]">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

interface FormSectionProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export function FormSection({ title, description, children, className }: FormSectionProps) {
  return (
    <section className={twMerge('space-y-3.5', className)}>
      <div className="space-y-0.5">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
        {description && (
          <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

const inputBase =
  'w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 disabled:opacity-60 aria-[invalid=true]:border-rose-500 dark:aria-[invalid=true]:border-rose-500';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return <input ref={ref} {...props} className={twMerge(inputBase, className)} />;
  }
);

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        {...props}
        className={twMerge(inputBase, 'h-auto min-h-20 p-3 leading-relaxed', className)}
      />
    );
  }
);

export const Checkbox = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Checkbox({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        type="checkbox"
        {...props}
        className={twMerge(
          'w-4 h-4 shrink-0 rounded border-zinc-300 dark:border-zinc-700 accent-emerald-600 disabled:opacity-50',
          className
        )}
      />
    );
  }
);
