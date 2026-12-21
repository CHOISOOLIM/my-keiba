import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'MY-KEIBA | 한국 경마 서비스 종료 안내',
  description: 'MY-KEIBA 한국 경마 분석 서비스는 2026년 12월에 종료했습니다.',
  verification: {
    google: 'EnpIaQYC3yA1yqF',
    other: {
      'naver-site-verification': 'fe9dfdbc93c42332402e58acd0ff97ef027fb1e8',
    },
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko">
      <body className="antialiased bg-slate-950 text-slate-100">{children}</body>
    </html>
  );
}
