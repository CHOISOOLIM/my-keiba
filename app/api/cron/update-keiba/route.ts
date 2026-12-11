import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!.trim(),
  process.env.SUPABASE_SERVICE_ROLE_KEY!.trim()
);

const KRA_KEY = process.env.KRA_API_KEY!.trim();

function cleanHorseName(name: unknown) {
  return String(name || '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .trim();
}

function cleanJockeyName(name: unknown) {
  return String(name || '')
    .replace(/^\([^)]+\)\s*/, '')
    .trim();
}

function parseRank(ord: unknown) {
  const num = parseInt(String(ord || '').replace(/[^0-9]/g, ''), 10);
  if (!num || num <= 0 || num > 30) return null;
  return num;
}

function parseRecordSeconds(rawTime: unknown, distance: number) {
  let t = Number(rawTime || 0);
  if (!t || t <= 0 || !distance) return null;
  if (t >= 300) t = t / 10;
  if (t >= 100) {
    const mins = Math.floor(t / 100);
    const secs = t - mins * 100;
    const totalSec = mins * 60 + secs;
    const speed = distance / totalSec;
    return speed >= 11 && speed <= 21 ? totalSec : null;
  }
  const speed = distance / t;
  return speed >= 11 && speed <= 21 ? t : null;
}

function parseYmdToTime(yyyymmdd: string) {
  const s = String(yyyymmdd || '');
  if (s.length !== 8) return 0;
  return Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
}

// 시간 감쇠(Time-Decay) 가중치 완화: 최근 6개월(1.0) > 6~12개월(0.8) > 1~3년(0.5)
function getTimeDecayWeight(recordDateStr: string, refDateStr: string) {
  const recTime = parseYmdToTime(recordDateStr);
  const refTime = parseYmdToTime(refDateStr);
  if (!recTime || !refTime) return 0.75;
  const diffDays = Math.max(0, (refTime - recTime) / (1000 * 60 * 60 * 24));
  if (diffDays <= 180) return 1.0;
  if (diffDays <= 365) return 0.8;
  return 0.5;
}

function getUpcomingWeekendDates() {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const day = kst.getUTCDay();
  const diffToFri = day <= 5 ? 5 - day : 6;
  const dates: string[] = [];
  for (let i = 0; i < 3; i++) {
    const d = new Date(kst);
    d.setUTCDate(kst.getUTCDate() + diffToFri + i);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    dates.push(`${yyyy}${mm}${dd}`);
  }
  return dates;
}

async function fetchKRA(url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    const text = await res.text();
    const json = JSON.parse(text);
    const items = json?.response?.body?.items?.item;
    if (!items) return [];
    return Array.isArray(items) ? items : [items];
  } catch {
    clearTimeout(timer);
    return null;
  }
}

// 3개년 데이터 + 최신성 가중치 + 표본 평활화 + 정규화 스코어링 엔진 v2 (predict-upcoming.mjs와 동일하게 유지)
function calculateTunedWinScore(
  horseStat: any,
  recentHistory: any[],
  jockeyStat: { wTotal: number; wWins: number; wPlaces: number } | undefined,
  distAvgSpeedMap: Map<string, number>,
  currentEntry: any,
  meetName: string,
  refDateStr: string
) {
  const gateNo = Number(currentEntry.chulNo || currentEntry.gate_no || 8);
  const targetDist = Number(currentEntry.rcDist || currentEntry.distance || 0);
  const currentWeight = Number(currentEntry.wgBudam || currentEntry.weight || 0);
  const isJeju = meetName === '제주';

  // [1] 게이트 위치 유리함 (단거리 안쪽 게이트 강조, 최대 4점)
  const isSprint = targetDist > 0 && targetDist <= 1300;
  const gateBonus =
    gateNo <= 3 ? (isSprint ? 4 : 2.5) : gateNo <= 6 ? 2 : gateNo <= 9 ? 1 : 0;

  // [2] 기수 역량 (3개년 가중치 반영, 제주는 기수 비중 강화 최대 15점, 서울/부경 최대 13점)
  let jockeyBonus = 4;
  let jockeyNote = '';
  if (jockeyStat && jockeyStat.wTotal >= 15) {
    const jWinRate = jockeyStat.wWins / jockeyStat.wTotal;
    const jPlaceRate = jockeyStat.wPlaces / jockeyStat.wTotal;
    const maxJ = isJeju ? 15 : 13;
    const mult = isJeju ? 50 : 44;
    jockeyBonus = Math.min(maxJ, Number((jWinRate * mult + jPlaceRate * 15).toFixed(1)));
    if (jWinRate >= 0.14) {
      jockeyNote = `기수 승률 ${(jWinRate * 100).toFixed(0)}%`;
    }
  }

  // DB 3개년 기록(최신성 가중치 적용)과 출전표 API 공식 통산 누적 통합
  const apiTotal = Number(currentEntry.rcCntT || 0);
  const apiWin = Number(currentEntry.ord1CntT || 0);
  const apiPlace = apiWin + Number(currentEntry.ord2CntT || 0) + Number(currentEntry.ord3CntT || 0);

  const validRecents = recentHistory.filter((r) => r.rank !== null);
  let wTotal = 0;
  let wWins = 0;
  let wPlaces = 0;
  for (const r of validRecents) {
    const w = getTimeDecayWeight(r.race_date, refDateStr);
    wTotal += w;
    if (r.rank === 1) wWins += w;
    if (r.rank <= 3) wPlaces += w;
  }

  const totalRaces = Math.max(horseStat?.total_races || 0, apiTotal, validRecents.length);
  // 화면 표시용 전적: 승수·출전수·%를 반드시 같은 출처에서 계산 (마사회 통산 우선, 없으면 DB 기록)
  const shownStarts = apiTotal > 0 ? apiTotal : validRecents.length;
  const shownWins = apiTotal > 0 ? apiWin : validRecents.filter((r) => r.rank === 1).length;
  const shownPlaces = apiTotal > 0 ? apiPlace : validRecents.filter((r) => r.rank <= 3).length;
  const shownWinPct = shownStarts > 0 ? Math.round((shownWins / shownStarts) * 100) : 0;
  const shownPlacePct = shownStarts > 0 ? Math.round((shownPlaces / shownStarts) * 100) : 0;

  // 순수 신예마 보수적 평가
  if (totalRaces === 0) {
    const rookieScore = Number((22 + jockeyBonus + gateBonus).toFixed(1));
    return {
      score: rookieScore,
      reason: ['첫 출주 신예마', jockeyNote, gateNo <= 4 ? `${gateNo}번 게이트` : null]
        .filter(Boolean)
        .join(' · '),
    };
  }

  // [3] 베이지안 표본 평활화 승률 + 연대율 (소표본 100% 뻥튀기 방지, 최대 36점)
  const rawWinRate = wTotal >= 2 ? wWins / wTotal : (apiTotal > 0 ? apiWin / apiTotal : 0);
  const rawPlaceRate = wTotal >= 2 ? wPlaces / wTotal : (apiTotal > 0 ? apiPlace / apiTotal : 0);
  const sampleReliability = Math.min(1, totalRaces / 6); // 6전 미만은 사전평균(12%/33%)으로 수렴
  const adjWinRate = rawWinRate * sampleReliability + 0.12 * (1 - sampleReliability);
  const adjPlaceRate = rawPlaceRate * sampleReliability + 0.33 * (1 - sampleReliability);

  const winScore = Math.min(21, adjWinRate * 100 * 0.58);
  const placeScore = Math.min(12, adjPlaceRate * 100 * 0.21);
  const consistencyBonus = totalRaces >= 6 && rawPlaceRate >= 0.5 ? 3 : 0;

  // [4] 최근 3경주 가중 평균 순위 (직전 1위 중복 보너스 완화, -6점 ~ +23.5점)
  let formScore = 8;
  let formNote = '';

  if (validRecents.length > 0) {
    const weights = [0.48, 0.32, 0.20];
    const last3 = validRecents.slice(0, 3);
    let weightedRankSum = 0;
    let weightTotal = 0;

    last3.forEach((r, idx) => {
      const w = weights[idx] || 0.20;
      weightedRankSum += Math.min(r.rank, 10) * w;
      weightTotal += w;
    });

    const wAvgRank = weightedRankSum / weightTotal;
    formScore = Math.max(0, 21 - (wAvgRank - 1) * 2.6);

    const last = last3[0];
    if (last3.length >= 3 && last3.every((r) => r.rank >= 6)) {
      formScore -= 6;
      formNote = `최근 부진(직전 ${last.rank}위)`;
    } else if (last.rank === 1) {
      formScore += 2.5;
      formNote = '직전 1위 우승';
    } else if (last.rank <= 3) {
      formScore += 1.5;
      formNote = `직전 ${last.rank}위 입상`;
    } else if (last3.length >= 2 && last.rank < last3[1].rank) {
      formScore += 1.2;
      formNote = `상승세(${last3[1].rank}→${last.rank}위)`;
    } else {
      formNote = `직전 ${last.rank}위`;
    }
  } else if (horseStat && horseStat.avg_rank > 0) {
    formScore = Math.max(0, 19 - (horseStat.avg_rank - 1) * 2.4);
  }

  // [5] 보정 주파 속도 지수 비중 강화 (최대 16점)
  let speedScore = 6;
  let speedNote = '';
  const speedDiffs: number[] = [];
  for (const r of validRecents.slice(0, 4)) {
    const sec = parseRecordSeconds(r.record_time, r.distance);
    if (sec) {
      const horseSpeed = r.distance / sec;
      const avgSpeed = distAvgSpeedMap.get(`${r.meet}_${r.distance}`);
      if (avgSpeed) speedDiffs.push(horseSpeed - avgSpeed);
    }
  }
  if (speedDiffs.length > 0) {
    const avgDiff = speedDiffs.reduce((a, b) => a + b, 0) / speedDiffs.length;
    const maxS = isJeju ? 12 : 16;
    speedScore = Math.max(0, Math.min(maxS, maxS / 2 + avgDiff * 20));
    if (avgDiff >= 0.12) speedNote = '상위 스피드';
  }

  // [6] 3개년 동일 거리 입상 적성 & 부담중량 증감 (제주 고부중 페널티 강화)
  let distBonus = 0;
  let distNote = '';
  if (targetDist > 0 && validRecents.length > 0) {
    const sameDist = validRecents.filter(
      (r) => r.distance > 0 && Math.abs(r.distance - targetDist) <= 100
    );
    const sameDistWins = sameDist.filter((r) => r.rank === 1).length;
    if (sameDistWins >= 2) {
      distBonus = 5.5;
      distNote = `${targetDist}m 다승적성`;
    } else if (sameDistWins === 1) {
      distBonus = 4;
      distNote = `${targetDist}m 우승적성`;
    } else if (sameDist.some((r) => r.rank <= 3)) {
      distBonus = 2.5;
      distNote = `${targetDist}m 입상적성`;
    }
  }

  let weightAdj = 0;
  let weightNote = '';
  if (currentWeight > 0 && validRecents.length > 0 && validRecents[0].weight > 0) {
    const diff = currentWeight - validRecents[0].weight;
    if (diff <= -1.5) {
      weightAdj = isJeju ? 4.0 : 2.5;
      weightNote = `감량(${diff.toFixed(1)}kg)`;
    } else if (diff >= 2.0) {
      weightAdj = isJeju ? -5.5 : -2.5;
      if (isJeju) weightNote = `증량주의(+${diff.toFixed(1)}kg)`;
    }
    if (isJeju && currentWeight >= 57.5) {
      weightAdj -= 2.5;
    }
  }

  const rawSum =
    winScore +
    placeScore +
    consistencyBonus +
    formScore +
    speedScore +
    distBonus +
    jockeyBonus +
    gateBonus +
    weightAdj;

  // [7] 100점 만점 기준 정규화 스케일링 (상위 15~20% 핵심 축마만 80점 이상 부여)
  const scaledScore = rawSum <= 70 ? rawSum : 70 + (rawSum - 70) * 0.62;
  const totalScore = Number(Math.min(96.5, Math.max(10, scaledScore)).toFixed(1));

  const reasons = [
    `승률 ${shownWinPct}%(${shownWins}/${shownStarts}전)`,
    `입상률 ${shownPlacePct}%`,
    formNote,
    speedNote,
    distNote,
    weightNote,
    jockeyNote,
    gateNo <= 3 ? `${gateNo}번 게이트` : null,
  ].filter(Boolean);

  return {
    score: totalScore,
    reason: reasons.join(' · '),
  };
}

export const maxDuration = 60;

export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization');
  const { searchParams } = new URL(request.url);
  const keyParam = searchParams.get('key');
  const cronSecret = process.env.CRON_SECRET;

  if (
    cronSecret &&
    authHeader !== `Bearer ${cronSecret}` &&
    keyParam !== cronSecret
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const meets = [
    { code: '1', name: '서울' },
    { code: '3', name: '부산경남' },
    { code: '2', name: '제주' },
  ];

  // 1. 최근 월 경주 성적 동기화 및 미채점 prediction_logs 자동 채점
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const yyyymm = `${kst.getUTCFullYear()}${String(kst.getUTCMonth() + 1).padStart(2, '0')}`;

  const todayKst = `${yyyymm}${String(kst.getUTCDate()).padStart(2, '0')}`;

  let newHistoryCount = 0;
  let gradedCount = 0;

  // 확정 순위 맵 (채점용): `${날짜}_${경마장}_${경주}_${마명}` → 순위
  const rankMap = new Map<string, number>();

  for (const meet of meets) {
    const url = `https://apis.data.go.kr/B551015/API214_1/RaceDetailResult_1?ServiceKey=${KRA_KEY}&pageNo=1&numOfRows=1000&meet=${meet.code}&rc_month=${yyyymm}&_type=json`;
    const items = await fetchKRA(url);
    if (!items) {
      return NextResponse.json({
        status: 'blocked_or_timeout',
        message: '해외 서버 IP 차단 또는 응답 지연으로 기존 DB 유지 (로컬 동기화 권장)',
      });
    }

    const historyRows: any[] = [];
    for (const item of items) {
      const hName = cleanHorseName(item.hrName);
      const rcDate = String(item.rcDate || '');
      const rcNo = Number(item.rcNo || 0);
      const rank = parseRank(item.ord);
      if (!hName || !rcDate || !rcNo) continue;
      // 아직 끝나지 않은 경주(오늘 이후 + 순위 없음)는 결과 테이블에 넣지 않음
      if (rank === null && rcDate >= todayKst) continue;

      historyRows.push({
        race_date: rcDate,
        meet: meet.name,
        race_no: rcNo,
        distance: Number(item.rcDist || 0),
        horse_name: hName,
        gate_no: Number(item.chulNo || 0),
        jockey_name: String(item.jkName || '').trim(),
        weight: Number(item.wgBudam || 0),
        rank,
        record_time: Number(item.rcTime || 0),
      });
      if (rank !== null) rankMap.set(`${rcDate}_${meet.name}_${rcNo}_${hName}`, rank);
    }

    // 한 줄씩이 아니라 500줄 단위로 한 번에 저장 (시간 초과 방지)
    for (let i = 0; i < historyRows.length; i += 500) {
      const { error } = await supabase
        .from('race_history')
        .upsert(historyRows.slice(i, i + 500), { onConflict: 'race_date,meet,race_no,horse_name' });
      if (!error) newHistoryCount += Math.min(500, historyRows.length - i);
    }
  }

  // 미채점 예측 기록을 한 번에 불러와 채점
  const { data: ungraded } = await supabase
    .from('prediction_logs')
    .select('id, race_date, meet, race_no, horse_name')
    .is('actual_rank', null);
  for (const log of ungraded || []) {
    const rank = rankMap.get(`${log.race_date}_${log.meet}_${log.race_no}_${cleanHorseName(log.horse_name)}`);
    if (rank === undefined) continue;
    const { error } = await supabase
      .from('prediction_logs')
      .update({ actual_rank: rank, is_win_hit: rank === 1, is_place_hit: rank <= 3 })
      .eq('id', log.id);
    if (!error) gradedCount++;
  }

  // 2. 이번 주 예정 출전표 확인 및 3개년+최신성 가중치 스코어링 갱신
  const targetDates = getUpcomingWeekendDates();
  const refToday = targetDates[0] || yyyymm + '01';
  let upcomingCount = 0;

  const rawEntriesList: { date: string; meetName: string; item: any }[] = [];
  const horseNameSet = new Set<string>();

  for (const date of targetDates) {
    for (const meet of meets) {
      const url = `https://apis.data.go.kr/B551015/API26_2/entrySheet_2?ServiceKey=${KRA_KEY}&pageNo=1&numOfRows=500&meet=${meet.code}&rc_date=${date}&_type=json`;
      const entries = await fetchKRA(url);
      if (!entries || entries.length === 0) continue;

      for (const item of entries) {
        if (!item.hrName) continue;
        rawEntriesList.push({ date, meetName: meet.name, item });
        horseNameSet.add(cleanHorseName(item.hrName));
      }
    }
  }

  if (rawEntriesList.length > 0) {
    const targetHorseNames = Array.from(horseNameSet);
    const [{ data: horsesData }, { data: recentRows }, { data: speedSampleRows }] = await Promise.all([
      supabase.from('horses').select('*').in('horse_name', targetHorseNames),
      supabase
        .from('race_history')
        .select('*')
        .in('horse_name', targetHorseNames)
        .order('race_date', { ascending: false })
        .limit(10000),
      supabase
        .from('race_history')
        .select('meet, distance, record_time, jockey_name, rank, race_date')
        .gte('race_date', '20250601')
        .limit(15000),
    ]);

    const horseMap = new Map((horsesData || []).map((h) => [h.horse_name, h]));
    const historyMap = new Map<string, any[]>();
    for (const r of recentRows || []) {
      if (!historyMap.has(r.horse_name)) historyMap.set(r.horse_name, []);
      historyMap.get(r.horse_name)!.push(r);
    }

    const jockeyStats: Record<string, { wTotal: number; wWins: number; wPlaces: number }> = {};
    const speedBuckets = new Map<string, { sum: number; cnt: number }>();

    for (const row of speedSampleRows || []) {
      const jk = cleanJockeyName(row.jockey_name);
      if (jk && row.rank !== null && row.race_date < refToday) {
        const w = getTimeDecayWeight(row.race_date, refToday);
        if (!jockeyStats[jk]) jockeyStats[jk] = { wTotal: 0, wWins: 0, wPlaces: 0 };
        jockeyStats[jk].wTotal += w;
        if (row.rank === 1) jockeyStats[jk].wWins += w;
        if (row.rank <= 3) jockeyStats[jk].wPlaces += w;
      }

      const sec = parseRecordSeconds(row.record_time, row.distance);
      if (sec) {
        const sKey = `${row.meet}_${row.distance}`;
        if (!speedBuckets.has(sKey)) speedBuckets.set(sKey, { sum: 0, cnt: 0 });
        const b = speedBuckets.get(sKey)!;
        b.sum += row.distance / sec;
        b.cnt += 1;
      }
    }

    const distAvgSpeedMap = new Map<string, number>();
    for (const [k, v] of speedBuckets.entries()) {
      distAvgSpeedMap.set(k, v.sum / v.cnt);
    }

    const upcomingRows: any[] = [];
    for (const { date, meetName, item } of rawEntriesList) {
      const rawHorseName = String(item.hrName).trim();
      const normName = cleanHorseName(rawHorseName);
      const jkName = cleanJockeyName(item.jkName);

      const stat = horseMap.get(normName);
      // 예측 대상 경주일 '이전' 기록만 사용 (당일·미래 결과 누설 방지)
      const recents = (historyMap.get(normName) || []).filter((r) => r.race_date < date);
      const { score, reason } = calculateTunedWinScore(
        stat,
        recents,
        jockeyStats[jkName],
        distAvgSpeedMap,
        item,
        meetName,
        date
      );

      upcomingRows.push({
        race_date: date,
        meet: meetName,
        race_no: Number(item.rcNo || 0),
        distance: Number(item.rcDist || 0),
        gate_no: Number(item.chulNo || 0),
        horse_name: rawHorseName,
        jockey_name: String(item.jkName || '').trim(),
        weight: Number(item.wgBudam || 0),
        ai_score: score,
        reason,
      });
    }

    await supabase.from('upcoming_races').delete().neq('id', 0);
    for (let i = 0; i < upcomingRows.length; i += 100) {
      await supabase.from('upcoming_races').insert(upcomingRows.slice(i, i + 100));
    }
    upcomingCount = upcomingRows.length;

    // 경주별 상위 3두를 prediction_logs에 스냅샷 기록 (아직 없는 경우만)
    const grouped = new Map<string, any[]>();
    for (const r of upcomingRows) {
      const k = `${r.race_date}_${r.meet}_${r.race_no}`;
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k)!.push(r);
    }

    const snapshotRows: any[] = [];
    for (const [, list] of grouped.entries()) {
      list.sort((a, b) => b.ai_score - a.ai_score);
      list.slice(0, 3).forEach((p, idx) => {
        snapshotRows.push({
          race_date: p.race_date,
          meet: p.meet,
          race_no: p.race_no,
          distance: p.distance,
          predicted_rank: idx + 1,
          gate_no: p.gate_no,
          horse_name: cleanHorseName(p.horse_name),
          jockey_name: p.jockey_name,
          ai_score: p.ai_score,
          reason: p.reason,
        });
      });
    }
    // 이미 기록된 사전 예측은 절대 덮어쓰지 않음 (ignoreDuplicates)
    for (let i = 0; i < snapshotRows.length; i += 200) {
      await supabase
        .from('prediction_logs')
        .upsert(snapshotRows.slice(i, i + 200), {
          onConflict: 'race_date,meet,race_no,predicted_rank',
          ignoreDuplicates: true,
        });
    }
  }

  return NextResponse.json({
    status: 'ok',
    newHistoryCount,
    gradedCount,
    upcomingCount,
  });
}