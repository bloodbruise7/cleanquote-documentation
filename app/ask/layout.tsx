import '../portal.css';

// Signed-in surface: never indexed, even after PORTAL_LIVE removes the gate's
// blanket X-Robots-Tag header.
export const metadata = {
  title: 'Ask about CleanQuote',
  robots: { index: false, follow: false },
};

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <div className="cq-portal">{children}</div>;
}
