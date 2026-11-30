import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';

interface RaceHorse {
  id: number;
  race_date: string;
  meet: string;
  race_no: number;
  distance: number;
  gate_no: number;
  horse_name: string;
  jockey_name: string;
  weight?: number;
  ai_score: number;
  reason: string;
  actual_rank?: number | null;
}

const SLUG_TO_MEET: Record<string, string> = {
  seoul: '서울',
  busan: '부산경남',
  jeju: '제주',
};

function resolveMeet(param: string) {
  const decoded = decodeURIComponent(param);
  return SLUG_TO_MEET[decoded.toLowerCase()] || decoded;
}

function formatDateLabel(yyyymmdd: string) {
  if (!yyyymmdd || yyyymmdd.length !== 8) return yyyymmdd;
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  const dateObj = new Date(y, m - 1, d);
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  return `${y}년 ${m}월 ${d}일(${days[dateObj.getDay()]})`;
}

function findDarkHorse(horses: RaceHorse[]): RaceHorse | null {
  if (horses.length < 5) return null;
  const top1Score = horses[0]?.ai_score ?? 0;
  let bestHorse: RaceHorse | null = null;
  let bestDarkScore = 0;

  for (const h of horses.slice(2)) {
    if (h.ai_score < 28 || h.ai_score < top1Score * 0.55) continue;
    const r = String(h.reason || '');
    let darkScore = 0;
    let signalCount = 0;
    if (r.includes('상위 스피드')) { darkScore += 2.2; signalCount += 1; }
    if (r.includes('감량')) { darkScore += 2.2; signalCount += 1; }
    if (r.includes('적성')) { darkScore += 2.0; signalCount += 1; }
    if (r.includes('상승세')) { darkScore += 1.8; signalCount += 1; }
    if (r.includes('기수 승률')) { darkScore += 1.5; signalCount += 1; }
    if (h.gate_no >= 1 && h.gate_no <= 3) { darkScore += 1.2; signalCount += 1; }
    if (!r.includes('1위 우승')) darkScore += 1.5;

    if (signalCount >= 2) {
      const totalMetric = darkScore * 10 + h.ai_score * 0.2;
      if (totalMetric > bestDarkScore) {
        bestDarkScore = totalMetric;
        bestHorse = h;
      }
    }
  }
  return bestHorse;
}

async function fetchRaceData(date: string, meet: string, raceNo: number) {
  const { data: upcoming } = await supabase
    .from('upcoming_races')
    .select('*')
    .eq('race_date', date)
    .eq('meet', meet)
    .eq('race_no', raceNo)
    .order('ai_score', { ascending: false });

  if (upcoming && upcoming.length > 0) {
    return { horses: upcoming as RaceHorse[], isFinished: false };
  }

  const { data: logs } = await supabase
    .from('prediction_logs')
    .select('*')
    .eq('race_date', date)
    .eq('meet', meet)
    .eq('race_no', raceNo)
    .order('predicted_rank', { ascending: true });

  return { horses: (logs ?? []) as RaceHorse[], isFinished: true };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ date: string; meet: string; no: string }>;
}): Promise<Metadata> {
  const { date, meet: meetParam, no } = await params;
  const meet = resolveMeet(meetParam);
  const raceNo = Number(no);
  const dateText = formatDateLabel(date);

  return {
    title: `${dateText} ${meet} ${raceNo}경주 AI 승률 분석 & 복병마 예측 | MY-KEIBA`,
    description: `${dateText} ${meet} ${raceNo}경주 한국마사회 실전 데이터 기반 AI 1등 유력마, 고배당 복병마, 전체 출전마 스코어링 분석표입니다.`,
  };
}

async function RaceDetailContent({
  params,
}: {
  params: Promise<{ date: string; meet: string; no: string }>;
}) {
  const { date, meet: meetParam, no } = await params;
  const meet = resolveMeet(meetParam);
  const raceNo = Number(no);
  const { horses, isFinished } = await fetchRaceData(date, meet, raceNo);

  if (horses.length === 0) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6">
        <p className="text-slate-400 mb-4">해당 경주 데이터를 찾을 수 없습니다.</p>
        <Link
          href="/"
          className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold text-sm"
        >
          ← 메인으로 돌아가기
        </Link>
      </div>
    );
  }

  const top1 = horses[0];
  const top2 = horses[1];
  const darkHorse = findDarkHorse(horses);
  const distance = top1.distance;
  const scoreGap = top1 && top2 ? top1.ai_score - top2.ai_score : 0;
  const raceTypeText =
    scoreGap >= 12
      ? '1순위 유력마의 우세가 뚜렷한 단승 강력추천 경주'
      : scoreGap <= 4.5
      ? '상위권 마필 간 점수 차가 좁아 이변 가능성이 있는 접전 경주'
      : '상위 2~3두 중심의 안정적인 전개가 예상되는 경주';

  return (
    <div className="max-w-3xl mx-auto px-4 pt-6 space-y-5">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-amber-400 transition"
      >
        ← 전체 경주 목록으로 돌아가기
      </Link>

      <header className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="px-2.5 py-0.5 text-xs font-bold rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">
            {meet}
          </span>
          <h1 className="text-2xl font-black text-white">
            {raceNo}경주 AI 상세 분석
          </h1>
          {isFinished && (
            <span className="px-2 py-0.5 text-[11px] font-bold rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
              경주 종료 · 검증 완료
            </span>
          )}
        </div>
        <p className="text-xs text-slate-400 mt-1.5">
          {formatDateLabel(date)} · 경주거리 {distance}m · 분석 대상 {horses.length}두
        </p>

        <div className="mt-4 p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 text-xs leading-relaxed text-slate-300">
          <strong className="text-amber-400 block mb-1">AI 경주 요약 리포트</strong>
          이번 {meet} {raceNo}경주({distance}m)는 <strong>{raceTypeText}</strong>입니다. AI
          스코어링 1순위는 <strong>{top1.gate_no}번 {top1.horse_name}</strong>(기수{' '}
          {top1.jockey_name}, AI 점수 {top1.ai_score.toFixed(1)}점)이며
          {top2
            ? `, 2순위 ${top2.gate_no}번 ${top2.horse_name}(${top2.ai_score.toFixed(1)}점)과 ${scoreGap.toFixed(1)}점 차이를 보이고 있습니다.`
            : '.'}
          {darkHorse && (
            <>
              {' '}
              고배당 변수로는 <strong>{darkHorse.gate_no}번 {darkHorse.horse_name}</strong>(기수{' '}
              {darkHorse.jockey_name})가 반등 조건을 충족해 복병마로 포착되었습니다.
            </>
          )}
        </div>
      </header>

      {darkHorse && (
        <section className="p-4 rounded-2xl bg-gradient-to-r from-fuchsia-500/15 via-purple-500/10 to-transparent border border-fuchsia-500/35">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs font-black text-fuchsia-300">⚡ 복병마 (고배당 주의)</span>
              <div className="text-lg font-extrabold text-white mt-0.5">
                {darkHorse.gate_no}번 {darkHorse.horse_name}{' '}
                <span className="text-xs font-normal text-slate-300">
                  (기수 {darkHorse.jockey_name}
                  {darkHorse.weight ? ` · ${darkHorse.weight}kg` : ''})
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">{darkHorse.reason}</p>
            </div>
            <div className="text-right">
              <div className="text-[11px] text-fuchsia-300/80">AI 점수</div>
              <div className="text-xl font-black text-fuchsia-300">
                {darkHorse.ai_score.toFixed(1)}
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-4 py-3 bg-slate-800/70 border-b border-slate-800 font-extrabold text-sm text-white">
          전체 출전마 AI 스코어링 순위표
        </div>
        <div className="divide-y divide-slate-800/80">
          {horses.map((h, idx) => (
            <div
              key={h.id}
              className={`p-3.5 flex items-center justify-between gap-3 ${
                idx === 0 ? 'bg-amber-500/5' : ''
              }`}
            >
              <div className="flex items-start gap-3 min-w-0">
                <span
                  className={`w-6 h-6 mt-0.5 rounded-md font-black text-xs flex items-center justify-center shrink-0 ${
                    idx === 0
                      ? 'bg-amber-500 text-slate-950'
                      : idx === 1
                      ? 'bg-slate-300 text-slate-950'
                      : idx === 2
                      ? 'bg-amber-700 text-white'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {idx + 1}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap text-sm">
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-bold text-xs">
                      {h.gate_no}번
                    </span>
                    <span className="font-extrabold text-white">{h.horse_name}</span>
                    <span className="text-xs text-slate-400">
                      ({h.jockey_name}
                      {h.weight ? ` · ${h.weight}kg` : ''})
                    </span>
                    {darkHorse?.id === h.id && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/40">
                        ⚡ 복병
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">{h.reason}</p>
                </div>
              </div>

              <div className="text-right shrink-0">
                <div className="text-base font-black text-amber-400">
                  {h.ai_score.toFixed(1)}
                </div>
                {h.actual_rank && (
                  <div className="text-[11px] font-bold text-emerald-400">
                    실제 {h.actual_rank}착
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export default function RaceDetailPage({
  params,
}: {
  params: Promise<{ date: string; meet: string; no: string }>;
}) {
  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 pb-16">
      <Suspense
        fallback={
          <div className="max-w-3xl mx-auto px-4 pt-20 text-center text-sm text-slate-400">
            경주 상세 분석 데이터를 불러오는 중입니다...
          </div>
        }
      >
        <RaceDetailContent params={params} />
      </Suspense>
    </main>
  );
}