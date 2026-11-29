'use client';

import { useEffect } from 'react';
import Link from 'next/link';

export default function WorkspaceError({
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
    console.error('[oakattest] Workspace error:', error);
  }, [error]);

  return (
    <div className="mx-auto my-12 max-w-lg rounded-lg border border-[var(--oak-border)] bg-[var(--panel-surface)] p-6 shadow-xs">
      <p className="text-xs font-medium uppercase tracking-wider text-[var(--oak-shield)]">
        Workspace error
      </p>
      <h2 className="mt-2 text-lg font-semibold text-slate-900">
        This view could not be loaded
      </h2>
      <p className="mt-2 text-sm leading-6 text-slate-600">
        Your assessment records were not altered. Retry this view or return to the dashboard.
      </p>
      {digest && <p className="mt-3 font-mono text-xs text-slate-500">Reference: {digest}</p>}
      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => retry()}
          className="rounded-md bg-[var(--oak-shield)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--oak-shield-hover)]"
        >
          Retry
        </button>
        <Link
          href="/dashboard"
          className="rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] px-4 py-2 text-sm font-medium text-slate-800 hover:bg-[var(--oak-mist)]"
        >
          Dashboard
        </Link>
      </div>
    </div>
  );
}
