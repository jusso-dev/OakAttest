'use client';

import { useEffect } from 'react';
import Link from 'next/link';

export default function AppSegmentError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const digest =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  useEffect(() => {
    console.error('[oakattest] Route error:', error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-start justify-center px-6 py-16">
      <div className="w-full rounded-lg border border-[var(--oak-border)] bg-[var(--panel-surface)] p-6 shadow-xs">
        <p className="text-xs font-medium uppercase tracking-wider text-[var(--oak-shield)]">
          Unexpected error
        </p>
        <h1 className="mt-2 text-xl font-semibold text-slate-900">Something went wrong</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          OakAttest could not complete this request. Try again, or return to the dashboard.
        </p>
        {digest && (
          <p className="mt-3 font-mono text-xs text-slate-500">Reference: {digest}</p>
        )}
        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => retry()}
            className="rounded-md bg-[var(--oak-shield)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--oak-shield-hover)]"
          >
            Try again
          </button>
          <Link
            href="/dashboard"
            className="rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] px-4 py-2 text-sm font-medium text-slate-800 hover:bg-[var(--oak-mist)]"
          >
            Go to dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
