'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const links = [
  ['Dashboard', '/'],
  ['DRO Workspace', '/dro'],
  ['AI Center', '/ai'],
  ['Demo Account', '/demo-account'],
  ['Demo Trading', '/demo-trading'],
  ['Wallet', '/wallet'],
  ['Performance', '/trading-history'],
  ['Recovery', '/trading-recovery'],
  ['Strategy Lab', '/strategy-lab'],
  ['Data Quality', '/dro/data-quality'],
  ['Settings', '/settings'],
  ['Phone Control', '/phone-control'],
];

export default function SiteNavigation() {
  const pathname = usePathname();
  if (pathname === '/' || pathname === '/auth' || pathname === '/ai' || pathname === '/dro' || pathname === '/phone-control') return null;

  return (
    <nav className="siteRouteNav" aria-label="DRO main navigation">
      <Link className="siteRouteBrand" href="/">DRO<span> / </span>INTELLIGENCE</Link>
      <div className="siteRouteLinks">
        {links.filter(([, href]) => href !== '/').map(([label, href]) => (
          <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined} className={pathname === href ? 'active' : ''}>{label}</Link>
        ))}
      </div>
    </nav>
  );
}
