import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL.trim(),
  process.env.SUPABASE_SERVICE_ROLE_KEY.trim()
);

const KRA_KEY = process.env.KRA_API_KEY.trim();

// 공공데이터포털은 해외 서버(GitHub Actions)의 접속을 자주 끊는다.
// 먼저 바로 불러 보고, 안 되면 서울 리전에서 도는 우리 사이트의 /api/kra 를 거쳐서 불러온다.
const KRA_PROXY_URL = (process.env.KRA_PROXY_URL || 'https://my-keiba-beta.vercel.app/api/kra').trim();
async function kraFetch(endpoint, params) {
  const qs = new URLSearchParams(params).toString();
  try {
    return await fetch(`https://apis.data.go.kr/B551015/${endpoint}?ServiceKey=${KRA_KEY}&${qs}`, {
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    console.warn(`[KRA] 바로 연결 실패 (${e.cause?.code || e.message}), 서울 서버를 거쳐 다시 시도합니다.`);
  }
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${KRA_PROXY_URL}?endpoint=${encodeURIComponent(endpoint)}&${qs}`, {
        headers: { 'x-kra-key': KRA_KEY },
        signal: AbortSignal.timeout(50000),
      });
      if (res.status === 401) throw new Error('서울 서버가 KRA_API_KEY를 받지 않았어요 (Vercel과 GitHub의 KRA_API_KEY가 같은지 확인)');
      if (res.ok) return res;
      lastErr = new Error(`서울 서버 응답 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
  }
  throw lastErr;
}

function cleanHorseName(name) {
  return String(name || '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .trim();
}

function cleanJockeyName(name) {
  return String(name || '')
    .replace(/^\([^)]+\)\s*/, '')
    .trim();
}

function parseRecordSeconds(rawTime, distance) {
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

function parseYmdToTime(yyyymmdd) {
  const s = String(yyyymmdd || '');
  if (s.length !== 8) return 0;
  return Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
}

// 시간 감쇠(Time-Decay) 가중치 완화: 최근 6개월(1.0) > 6~12개월(0.8) > 1~3년(0.5)
function getTimeDecayWeight(recordDateStr, refDateStr) {
  const recTime = parseYmdToTime(recordDateStr);
  const refTime = parseYmdToTime(refDateStr);
  if (!recTime || !refTime) return 0.75;
  const diffDays = Math.max(0, (refTime - recTime) / (1000 * 60 * 60 * 24));
  if (diffDays <= 180) return 1.0;
  if (diffDays <= 365) return 0.8;
  return 0.5;
}

function getThisWeekendDates() {
  const now = new Date();
  const day = now.getDay();
  const diffToFri = day <= 5 ? 5 - day : 6;
  const dates = [];
  for (let i = 0; i < 3; i++) {
    const d = new Date(now);
    d.setDate(now.getDate() + diffToFri + i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    dates.push(`${yyyy}${mm}${dd}`);
  }
  return dates;
}

async function fetchAllRows(table, orderCol = 'race_date') {
  let all = [];
  let from = 0;
  const step = 1000;
  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .order(orderCol, { ascending: false })
      .range(from, from + step - 1);
    if (error || !data || data.length === 0) break;
    all = all.concat(data);
    if (data.length < step) break;
    from += step;
  }
  return all;
}

function getKstTodayStr() {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return `${kst.getUTCFullYear()}${String(kst.getUTCMonth() + 1).padStart(2, '0')}${String(kst.getUTCDate()).padStart(2, '0')}`;
}

function parseRank(ord) {
  const num = parseInt(String(ord || '').replace(/[^0-9]/g, ''), 10);
  if (!num || num <= 0 || num > 30) return null;
  return num;
}

// 이번 달 확정 경주 결과를 race_history에 동기화 (끝나지 않은 경주는 제외)
async function syncMonthResults() {
  const today = getKstTodayStr();
  const yyyymm = today.slice(0, 6);
  const meets = [
    { code: '1', name: '서울' },
    { code: '3', name: '부산경남' },
    { code: '2', name: '제주' },
  ];
  let saved = 0;
  for (const meet of meets) {
    try {
      const res = await kraFetch('API214_1/RaceDetailResult_1', { pageNo: '1', numOfRows: '1000', meet: meet.code, rc_month: yyyymm, _type: 'json' });
      const json = JSON.parse(await res.text());
      let items = json?.response?.body?.items?.item;
      if (!items) continue;
      if (!Array.isArray(items)) items = [items];
      const rows = [];
      for (const item of items) {
        const hName = cleanHorseName(item.hrName);
        const rcDate = String(item.rcDate || '');
        const rcNo = Number(item.rcNo || 0);
        const rank = parseRank(item.ord);
        if (!hName || !rcDate || !rcNo) continue;
        if (rank === null && rcDate >= today) continue;
        rows.push({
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
      }
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await supabase
          .from('race_history')
          .upsert(rows.slice(i, i + 500), { onConflict: 'race_date,meet,race_no,horse_name' });
        if (error) console.error('race_history 저장 오류:', error.message);
        else saved += Math.min(500, rows.length - i);
      }
    } catch (e) {
      console.error(`${meet.name} 결과 동기화 실패 (건너뜀):`, e.message);
    }
  }
  console.log(`이번 달 확정 결과 ${saved}건 동기화 완료.`);
}

async function fetchUpcomingEntries(rcDate, meet = '1') {
  const res = await kraFetch('API26_2/entrySheet_2', { pageNo: '1', numOfRows: '500', meet: String(meet), rc_date: String(rcDate), _type: 'json' });
  const text = await res.text();
  try {
    const json = JSON.parse(text);
    const items = json?.response?.body?.items?.item;
    if (!items) return [];
    return Array.isArray(items) ? items : [items];
  } catch {
    return [];
  }
}

// 3개년 데이터 + 최신성 가중치 + 표본 평활화 + 정규화 스코어링 엔진 v2
function calculateTunedWinScore(horseStat, recentHistory, jockeyStat, distAvgSpeedMap, currentEntry, meetName, refDateStr) {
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
  const speedDiffs = [];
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

async function runPredictionAndBacktest() {
  await syncMonthResults();

  const targetDates = getThisWeekendDates();
  const refToday = targetDates[0] || '20261204';
  const todayKst = getKstTodayStr();

  const [horsesData, allHistory] = await Promise.all([
    fetchAllRows('horses', 'horse_name'),
    fetchAllRows('race_history', 'race_date'),
  ]);

  console.log(`3개년 정밀 엔진 v2 실행 중 (총 ${allHistory.length.toLocaleString()}건 실전 데이터 + 표본 평활화 적용)...`);

  const horseMap = new Map(horsesData.map((h) => [h.horse_name, h]));
  const historyMap = new Map();
  const jockeyStats = {};
  const speedBuckets = new Map();

  for (const row of allHistory) {
    if (!historyMap.has(row.horse_name)) historyMap.set(row.horse_name, []);
    historyMap.get(row.horse_name).push(row);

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
      const b = speedBuckets.get(sKey);
      b.sum += row.distance / sec;
      b.cnt += 1;
    }
  }

  const distAvgSpeedMap = new Map();
  for (const [k, v] of speedBuckets.entries()) {
    distAvgSpeedMap.set(k, v.sum / v.cnt);
  }

  // 1. 이번 주 예정 경주 예측 계산
  const meets = [
    { code: '1', name: '서울' },
    { code: '3', name: '부산경남' },
    { code: '2', name: '제주' },
  ];

  const upcomingRows = [];
  for (const date of targetDates) {
    for (const meet of meets) {
      const entries = await fetchUpcomingEntries(date, meet.code);
      if (entries.length === 0) continue;

      for (const item of entries) {
        if (!item.hrName) continue;
        const rawHorseName = String(item.hrName).trim();
        const normalizedName = cleanHorseName(rawHorseName);
        const jkName = cleanJockeyName(item.jkName);

        const stat = horseMap.get(normalizedName);
        // 예측 대상 경주일 '이전' 기록만 사용 (당일·미래 결과 누설 방지)
        const recents = (historyMap.get(normalizedName) || []).filter((r) => r.race_date < date);
        const { score, reason } = calculateTunedWinScore(
          stat,
          recents,
          jockeyStats[jkName],
          distAvgSpeedMap,
          item,
          meet.name,
          date
        );

        upcomingRows.push({
          race_date: date,
          meet: meet.name,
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
    }
  }

  if (upcomingRows.length > 0) {
    await supabase.from('upcoming_races').delete().neq('id', 0);
    for (let i = 0; i < upcomingRows.length; i += 100) {
      const chunk = upcomingRows.slice(i, i + 100);
      await supabase.from('upcoming_races').insert(chunk);
    }
    console.log(`이번 주 예정 경주 ${upcomingRows.length}두 3개년+최신성 가중치 스코어링 저장 완료.`);
  }

  // 2. 최근 12개 경마일 백테스트 검증
  const uniqueDates = Array.from(
    new Set(allHistory.filter((r) => r.rank !== null && r.race_date < todayKst).map((r) => r.race_date))
  ).sort();
  const recentTestDates = uniqueDates.slice(-12);

  const raceGroups = new Map();
  for (const r of allHistory) {
    if (!recentTestDates.includes(r.race_date)) continue;
    const key = `${r.race_date}_${r.meet}_${r.race_no}`;
    if (!raceGroups.has(key)) raceGroups.set(key, []);
    raceGroups.get(key).push(r);
  }

  const logRows = [];
  for (const [, runners] of raceGroups.entries()) {
    if (runners.length < 5) continue;
    const raceDate = runners[0].race_date;
    const meetName = runners[0].meet;

    const scoredRunners = runners.map((runner) => {
      const priorRecords = (historyMap.get(runner.horse_name) || []).filter(
        (h) => h.race_date < raceDate && h.rank !== null
      );
      const priorStat =
        priorRecords.length > 0
          ? {
              total_races: priorRecords.length,
              win_count: priorRecords.filter((x) => x.rank === 1).length,
              place_count: priorRecords.filter((x) => x.rank <= 3).length,
              avg_rank:
                priorRecords.reduce((acc, x) => acc + x.rank, 0) / priorRecords.length,
            }
          : null;

      const jk = cleanJockeyName(runner.jockey_name);
      const { score, reason } = calculateTunedWinScore(
        priorStat,
        priorRecords,
        jockeyStats[jk],
        distAvgSpeedMap,
        runner,
        meetName,
        raceDate
      );
      return { ...runner, ai_score: score, reason };
    });

    scoredRunners.sort((a, b) => b.ai_score - a.ai_score);
    const top3 = scoredRunners.slice(0, 3);

    top3.forEach((pick, idx) => {
      const actual = pick.rank;
      logRows.push({
        race_date: pick.race_date,
        meet: pick.meet,
        race_no: pick.race_no,
        distance: pick.distance,
        predicted_rank: idx + 1,
        gate_no: pick.gate_no,
        horse_name: pick.horse_name,
        jockey_name: pick.jockey_name,
        ai_score: pick.ai_score,
        reason: pick.reason,
        actual_rank: actual,
        is_win_hit: actual === 1,
        is_place_hit: actual !== null && actual <= 3,
      });
    });
  }

  // 백테스트 기록: 이미 있는 기록(특히 사전 예측)은 절대 지우거나 덮어쓰지 않고, 빈 날짜만 채움
  for (let i = 0; i < logRows.length; i += 200) {
    const { error } = await supabase
      .from('prediction_logs')
      .upsert(logRows.slice(i, i + 200), {
        onConflict: 'race_date,meet,race_no,predicted_rank',
        ignoreDuplicates: true,
      });
    if (error) console.error('prediction_logs 저장 오류:', error.message);
  }

  // 3. 이번 주 경주 사전 예측 스냅샷 (경주 전 기록 → 실전 성적의 근거, 이후 덮어쓰지 않음)
  const grouped = new Map();
  for (const r of upcomingRows) {
    const k = `${r.race_date}_${r.meet}_${r.race_no}`;
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k).push(r);
  }
  const snapshotRows = [];
  for (const [, list] of grouped.entries()) {
    list.sort((a, b) => b.ai_score - a.ai_score);
    list.slice(0, 3).forEach((pk, idx) => {
      snapshotRows.push({
        race_date: pk.race_date,
        meet: pk.meet,
        race_no: pk.race_no,
        distance: pk.distance,
        predicted_rank: idx + 1,
        gate_no: pk.gate_no,
        horse_name: cleanHorseName(pk.horse_name),
        jockey_name: pk.jockey_name,
        ai_score: pk.ai_score,
        reason: pk.reason,
      });
    });
  }
  for (let i = 0; i < snapshotRows.length; i += 200) {
    const { error } = await supabase
      .from('prediction_logs')
      .upsert(snapshotRows.slice(i, i + 200), {
        onConflict: 'race_date,meet,race_no,predicted_rank',
        ignoreDuplicates: true,
      });
    if (error) console.error('사전 예측 스냅샷 저장 오류:', error.message);
  }
  console.log(`이번 주 사전 예측 ${snapshotRows.length}건 기록 (기존 기록은 유지).`);

  // 4. 아직 채점 안 된 예측 기록 채점
  const rankMap = new Map();
  for (const r of allHistory) {
    if (r.rank !== null) rankMap.set(`${r.race_date}_${r.meet}_${r.race_no}_${r.horse_name}`, r.rank);
  }
  const { data: ungraded } = await supabase
    .from('prediction_logs')
    .select('id, race_date, meet, race_no, horse_name')
    .is('actual_rank', null);
  let graded = 0;
  for (const log of ungraded || []) {
    const rank = rankMap.get(`${log.race_date}_${log.meet}_${log.race_no}_${cleanHorseName(log.horse_name)}`);
    if (rank === undefined) continue;
    const { error } = await supabase
      .from('prediction_logs')
      .update({ actual_rank: rank, is_win_hit: rank === 1, is_place_hit: rank <= 3 })
      .eq('id', log.id);
    if (!error) graded++;
  }
  console.log(`예측 기록 ${graded}건 채점 완료.`);

  const top1Logs = logRows.filter((l) => l.predicted_rank === 1 && l.actual_rank !== null);
  const winHits = top1Logs.filter((l) => l.is_win_hit).length;
  const placeHits = top1Logs.filter((l) => l.is_place_hit).length;
  if (top1Logs.length > 0) {
    console.log(
      `백테스트(참고용): ${top1Logs.length}경주 중 1순위 단승 ${winHits}회(${((winHits / top1Logs.length) * 100).toFixed(1)}%), 연승 ${placeHits}회(${((placeHits / top1Logs.length) * 100).toFixed(1)}%)`
    );
  }
}

runPredictionAndBacktest();