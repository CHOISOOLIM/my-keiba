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

// 시간 감쇠(Time-Decay) 가중치: 최근 6개월(1.0) > 6~12개월(0.7) > 1~3년(0.4)
function getTimeDecayWeight(recordDateStr: string, refDateStr: string) {
  const recTime = parseYmdToTime(recordDateStr);
  const refTime = parseYmdToTime(refDateStr);
  if (!recTime || !refTime) return 0.7;
  const diffDays = Math.max(0, (refTime - recTime) / (1000 * 60 * 60 * 24));
  if (diffDays <= 180) return 1.0;
  if (diffDays <= 365) return 0.7;
  return 0.4;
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

  // [1] 게이트 위치 유리함
  const isSprint = targetDist > 0 && targetDist <= 1300;
  const gateBonus =
    gateNo <= 3 ? (isSprint ? 4 : 2.5) : gateNo <= 6 ? 2 : gateNo <= 9 ? 1 : 0;

  // [2] 기수 역량 (최신성 가중치 반영)
  let jockeyBonus = 4;
  let jockeyNote = '';
  if (jockeyStat && jockeyStat.wTotal >= 12) {
    const jWinRate = jockeyStat.wWins / jockeyStat.wTotal;
    const jPlaceRate = jockeyStat.wPlaces / jockeyStat.wTotal;
    const maxJ = isJeju ? 16 : 13;
    const mult = isJeju ? 52 : 44;
    jockeyBonus = Math.min(maxJ, Number((jWinRate * mult + jPlaceRate * 16).toFixed(1)));
    if (jWinRate >= 0.14) {
      jockeyNote = `기수 승률 ${(jWinRate * 100).toFixed(0)}%`;
    }
  }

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
  const winCount =
    apiTotal > 0 ? apiWin : validRecents.filter((r) => r.rank === 1).length;

  if (totalRaces === 0) {
    const rookieScore = Number((20 + jockeyBonus + gateBonus).toFixed(1));
    return {
      score: rookieScore,
      reason: ['첫 출주 신예마', jockeyNote, gateNo <= 4 ? `${gateNo}번 게이트` : null]
        .filter(Boolean)
        .join(' · '),
    };
  }

  // [3] 최신성 가중 승률 + 연대율 + 꾸준함 시너지
  const winRate = wTotal >= 2 ? wWins / wTotal : apiTotal > 0 ? apiWin / apiTotal : 0;
  const placeRate = wTotal >= 2 ? wPlaces / wTotal : apiTotal > 0 ? apiPlace / apiTotal : 0;
  const winScore = Math.min(24, winRate * 100 * 0.65);
  const placeScore = Math.min(14, placeRate * 100 * 0.25);
  const consistencyBonus = totalRaces >= 5 && placeRate >= 0.5 ? 4 : 0;

  // [4] 최근 3경주 가중 평균 순위 + 슬럼프 감점
  let formScore = 8;
  let formNote = '';

  if (validRecents.length > 0) {
    const weights = [0.55, 0.28, 0.17];
    const last3 = validRecents.slice(0, 3);
    let weightedRankSum = 0;
    let weightTotal = 0;

    last3.forEach((r, idx) => {
      const w = weights[idx] || 0.17;
      weightedRankSum += Math.min(r.rank, 10) * w;
      weightTotal += w;
    });

    const wAvgRank = weightedRankSum / weightTotal;
    formScore = Math.max(0, 23 - (wAvgRank - 1) * 2.9);

    const last = last3[0];
    if (last3.length >= 3 && last3.every((r) => r.rank >= 6)) {
      formScore -= 6;
      formNote = `최근 부진(직전 ${last.rank}위)`;
    } else if (last.rank === 1) {
      formScore += 5;
      formNote = '직전 1위 우승';
    } else if (last.rank <= 3) {
      formScore += 2.5;
      formNote = `직전 ${last.rank}위 입상`;
    } else if (last3.length >= 2 && last.rank < last3[1].rank) {
      formScore += 1.2;
      formNote = `상승세(${last3[1].rank}→${last.rank}위)`;
    } else {
      formNote = `직전 ${last.rank}위`;
    }
  } else if (horseStat && horseStat.avg_rank > 0) {
    formScore = Math.max(0, 20 - (horseStat.avg_rank - 1) * 2.5);
  }

  // [5] 보정 주파 속도 지수
  let speedScore = 5;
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
    const maxS = isJeju ? 10 : 13;
    speedScore = Math.max(0, Math.min(maxS, maxS / 2 + avgDiff * 17));
    if (avgDiff >= 0.12) speedNote = '상위 스피드';
  }

  // [6] 동일 거리 입상 적성 & 부담중량 증감
  let distBonus = 0;
  let distNote = '';
  if (targetDist > 0 && validRecents.length > 0) {
    const sameDist = validRecents.filter(
      (r) => r.distance > 0 && Math.abs(r.distance - targetDist) <= 100
    );
    if (sameDist.some((r) => r.rank === 1)) {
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
      weightAdj = isJeju ? 3.5 : 2;
      weightNote = `감량(${diff.toFixed(1)}kg)`;
    } else if (diff >= 2.0) {
      weightAdj = isJeju ? -3 : -2;
    }
  }

  const totalScore = Number(
    Math.max(
      10,
      winScore +
        placeScore +
        consistencyBonus +
        formScore +
        speedScore +
        distBonus +
        jockeyBonus +
        gateBonus +
        weightAdj
    ).toFixed(1)
  );

  const reasons = [
    `승률 ${(winRate * 100).toFixed(0)}%(${winCount}/${totalRaces}전)`,
    `입상률 ${(placeRate * 100).toFixed(0)}%`,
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

  let newHistoryCount = 0;
  let gradedCount = 0;

  for (const meet of meets) {
    const url = `https://apis.data.go.kr/B551015/API214_1/RaceDetailResult_1?ServiceKey=${KRA_KEY}&pageNo=1&numOfRows=1000&meet=${meet.code}&rc_month=${yyyymm}&_type=json`;
    const items = await fetchKRA(url);
    if (!items) {
      return NextResponse.json({
        status: 'blocked_or_timeout',
        message: '해외 서버 IP 차단 또는 응답 지연으로 기존 DB 유지 (로컬 동기화 권장)',
      });
    }

    for (const item of items) {
      const hName = cleanHorseName(item.hrName);
      const rcDate = String(item.rcDate || '');
      const rcNo = Number(item.rcNo || 0);
      const rank = parseRank(item.ord);
      if (!hName || !rcDate || !rcNo) continue;

      const { error } = await supabase.from('race_history').upsert(
        {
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
        },
        { onConflict: 'race_date,meet,race_no,horse_name' }
      );
      if (!error) newHistoryCount++;

      // 사후 검증 로그 채점
      if (rank !== null) {
        const { data: updated } = await supabase
          .from('prediction_logs')
          .update({
            actual_rank: rank,
            is_win_hit: rank === 1,
            is_place_hit: rank <= 3,
          })
          .eq('race_date', rcDate)
          .eq('meet', meet.name)
          .eq('race_no', rcNo)
          .eq('horse_name', hName)
          .is('actual_rank', null)
          .select('id');

        if (updated && updated.length > 0) gradedCount += updated.length;
      }
    }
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
      if (jk && row.rank !== null) {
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
      const recents = historyMap.get(normName) || [];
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

    for (const [, list] of grouped.entries()) {
      list.sort((a, b) => b.ai_score - a.ai_score);
      const top3 = list.slice(0, 3);
      for (let idx = 0; idx < top3.length; idx++) {
        const p = top3[idx];
        await supabase.from('prediction_logs').upsert(
          {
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
          },
          { onConflict: 'race_date,meet,race_no,predicted_rank', ignoreDuplicates: true }
        );
      }
    }
  }

  return NextResponse.json({
    status: 'ok',
    newHistoryCount,
    gradedCount,
    upcomingCount,
  });
}