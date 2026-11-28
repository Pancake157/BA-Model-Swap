import type { ReactNode } from 'react';

export const metadata = { title: 'Motion Swap Viewer' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, height: '100vh', fontFamily: 'system-ui, sans-serif', background: '#1b1f2a', color: '#e8ecf3' }}>
        {children}
      </body>
    </html>
  );
}
