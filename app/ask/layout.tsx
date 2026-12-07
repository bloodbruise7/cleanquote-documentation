import '../portal.css';

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <div className="cq-portal">{children}</div>;
}
