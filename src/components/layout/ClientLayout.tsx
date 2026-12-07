import React from 'react';
import { Header } from './Header';

export function ClientLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-50 flex flex-col">
      <Header showLogout={true} isClient={true} />
      <main className="flex-1 px-4 py-6 md:px-8 md:py-8">
        <div className="max-w-5xl mx-auto space-y-6">{children}</div>
      </main>
    </div>
  );
}
