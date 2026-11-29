'use client';

import { useEffect } from 'react';

export default function GlobalError({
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
    console.error('[oakattest] Fatal application error:', error);
  }, [error]);

  return (
    <html lang="en-AU">
      <body
        style={{
          margin: 0,
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#f6f8f4',
          color: '#0f172a',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          padding: '24px',
        }}
      >
        <main
          style={{
            maxWidth: '480px',
            width: '100%',
            backgroundColor: '#fffefa',
            border: '1px solid #bdd4c5',
            borderRadius: '8px',
            padding: '24px',
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: '12px',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              color: '#0f3f2c',
            }}
          >
            OakAttest
          </p>
          <h1 style={{ margin: '8px 0 0', fontSize: '20px', fontWeight: 600 }}>
            Something went wrong
          </h1>
          <p style={{ margin: '8px 0 0', fontSize: '14px', lineHeight: 1.5, color: '#475569' }}>
            An unexpected error interrupted this page. Try reloading the view.
          </p>
          {digest && (
            <p style={{ margin: '12px 0 0', fontSize: '12px', fontFamily: 'monospace', color: '#64748b' }}>
              Reference: {digest}
            </p>
          )}
          <button
            type="button"
            onClick={() => retry()}
            style={{
              marginTop: '20px',
              backgroundColor: '#0f3f2c',
              color: '#ffffff',
              border: 'none',
              borderRadius: '6px',
              padding: '8px 16px',
              fontSize: '14px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
