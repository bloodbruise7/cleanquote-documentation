'use client';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100svh',
          background: '#f4f8fe',
          color: '#16233a',
          fontFamily:
            'Poppins, ui-sans-serif, system-ui, -apple-system, Arial, sans-serif',
          lineHeight: 1.6,
          boxSizing: 'border-box',
        }}
      >
        <main
          id="main"
          style={{
            maxWidth: '40rem',
            margin: '0 auto',
            padding: 'clamp(2rem, 8vw, 5rem) 1.25rem',
            boxSizing: 'border-box',
          }}
        >
          <a
            href="/"
            aria-label="CleanQuote Help Center home"
            style={{
              display: 'inline-block',
              fontSize: '1.5rem',
              fontWeight: 800,
              letterSpacing: '-0.03em',
              lineHeight: 1,
              color: '#003366',
              textDecoration: 'none',
              marginBottom: '2rem',
            }}
          >
            Clean<span style={{ color: '#ff8c00' }}>Quote</span>
          </a>

          <div
            style={{
              background: '#ffffff',
              border: '1px solid #dce5ef',
              borderRadius: '16px',
              padding: 'clamp(1.5rem, 5vw, 2.5rem)',
            }}
          >
            <p
              style={{
                margin: '0 0 0.75rem',
                fontSize: '0.875rem',
                fontWeight: 600,
                color: '#003366',
              }}
            >
              Something went wrong
            </p>
            <h1
              style={{
                margin: '0 0 1rem',
                fontSize: 'clamp(1.75rem, 5vw, 2.5rem)',
                fontWeight: 700,
                letterSpacing: '-0.04em',
                lineHeight: 1.15,
                color: '#16233a',
              }}
            >
              We couldn&apos;t load the Help Center
            </h1>
            <p
              style={{
                margin: '0 0 1.25rem',
                color: '#4c5871',
                fontSize: '0.975rem',
              }}
            >
              An unexpected error occurred. Try reloading the page, or return to
              the Help Center home page.
            </p>
            {error.digest && (
              <p
                style={{
                  margin: '0 0 1.25rem',
                  color: '#4c5871',
                  fontSize: '0.85rem',
                }}
              >
                Error reference: <code>{error.digest}</code>
              </p>
            )}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '0.75rem',
                alignItems: 'center',
              }}
            >
              <button
                type="button"
                onClick={() => reset()}
                style={{
                  minHeight: '44px',
                  padding: '0.65rem 1.35rem',
                  borderRadius: '999px',
                  border: '1px solid #003366',
                  background: '#003366',
                  color: '#ffffff',
                  fontFamily: 'inherit',
                  fontSize: '0.9rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Try again
              </button>
              <a
                href="/"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  minHeight: '44px',
                  padding: '0.65rem 1.35rem',
                  borderRadius: '999px',
                  border: '1px solid #a5b5c9',
                  background: '#ffffff',
                  color: '#003366',
                  fontSize: '0.9rem',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                Back to Help Center home
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
