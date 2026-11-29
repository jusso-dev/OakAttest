import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-lg flex-col items-start justify-center px-6 py-16">
      <div className="w-full rounded-lg border border-[var(--oak-border)] bg-[var(--panel-surface)] p-6 shadow-xs">
        <p className="text-xs font-medium uppercase tracking-wider text-[var(--oak-shield)]">
          404 · Not found
        </p>
        <h1 className="mt-2 text-xl font-semibold text-slate-900">Page not found</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          The requested record or page does not exist, or you do not have access to view it.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link
            href="/dashboard"
            className="rounded-md bg-[var(--oak-shield)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--oak-shield-hover)]"
          >
            Go to dashboard
          </Link>
          <Link
            href="/signin"
            className="rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] px-4 py-2 text-sm font-medium text-slate-800 hover:bg-[var(--oak-mist)]"
          >
            Sign in
          </Link>
        </div>
      </div>
    </main>
  );
}
