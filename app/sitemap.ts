import type { MetadataRoute } from 'next';
import { supabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const BASE_URL = 'https://my-keiba-beta.vercel.app';

function meetToSlug(meet: string) {
  if (meet === '서울') return 'seoul';
  if (meet === '부산경남') return 'busan';
  if (meet === '제주') return 'jeju';
  return encodeURIComponent(meet);
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const urls: MetadataRoute.Sitemap = [
    {
      url: BASE_URL,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 1,
    },
  ];

  const [upcomingRes, logsRes] = await Promise.all([
    supabase.from('upcoming_races').select('race_date, meet, race_no'),
    supabase
      .from('prediction_logs')
      .select('race_date, meet, race_no')
      .eq('predicted_rank', 1)
      .order('race_date', { ascending: false })
      .limit(100),
  ]);

  const seen = new Set<string>();
  const allRows = [...(upcomingRes.data ?? []), ...(logsRes.data ?? [])];

  for (const row of allRows) {
    const slug = meetToSlug(row.meet);
    const key = `${row.race_date}/${slug}/${row.race_no}`;
    if (seen.has(key)) continue;
    seen.add(key);

    urls.push({
      url: `${BASE_URL}/race/${key}`,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 0.8,
    });
  }

  return urls;
}