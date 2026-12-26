import React from 'react';
import { Header } from './Header';

export function ClientLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-50 flex flex-col">
      <Header showLogout={true} isClient={true} />
      <main className="flex-1 px-4 py-4 sm:px-6 sm:py-7">
        <div className="max-w-[61rem] mx-auto space-y-6">{children}</div>
      </main>
    </div>
  );
}
