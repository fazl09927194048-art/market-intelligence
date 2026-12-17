import type { Metadata, Viewport } from 'next';
import { headers, cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import './globals.css';
import DROBehavior from './components/DROBehavior';
import LocaleDocument from './components/LocaleDocument';
import SiteNavigation from './components/SiteNavigation';

export const metadata: Metadata = {
  metadataBase: new URL('https://market-intelligence-840b.onrender.com'),
  title: { default: 'Market Intelligence — Crypto & Markets', template: '%s | Market Intelligence' },
  description: 'Fast market intelligence for crypto, global markets, macro headlines and live signals.',
  keywords: ['crypto news','bitcoin','ethereum','market news','financial markets','market intelligence','forex','gold','oil'],
  robots: { index: true, follow: true },
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg', apple: '/icon.svg' },
  openGraph: { title: 'Market Intelligence', description: 'Crypto, markets and breaking intelligence in one dashboard.', type: 'website', url: 'https://market-intelligence-840b.onrender.com' },
};

export const viewport: Viewport = { themeColor: '#06080c', width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const requestHeaders = await headers();
  const pathname = requestHeaders.get('x-dro-pathname') || '/';
  if (!pathname.startsWith('/auth')) {
    const jar = await cookies();
    const cookieHeader = jar.getAll().map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
    let user = null;
    try {
      user = await getCurrentUser(cookieHeader);
    } catch {
      user = null;
    }
    if (!user) {
      const search = requestHeaders.get('x-dro-search') || '';
      redirect('/auth?next=' + encodeURIComponent(pathname + search));
    }
  }

  return <html lang="en" dir="ltr"><body><LocaleDocument /><SiteNavigation /><DROBehavior />{children}<footer className="globalAppBar" aria-label="DRO downloads"><span className="globalAppBarBrand">xXx DRO Android</span><a className="globalAppBarPrimary" href="https://github.com/fazl09927194048-art/market-intelligence/releases/latest/download/app-debug.apk">دانلود نسخه اپلیکیشن</a><a className="globalAppBarLink" href="/extension">افزونه</a></footer></body></html>;
}
