import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { postToThreads } from './post-threads.mjs';

dotenv.config({ path: '.env.local' });

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL.trim(),
  process.env.SUPABASE_SERVICE_ROLE_KEY.trim()
);

const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const PERSONAL_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const CHANNEL_CHAT_ID = (process.env.TELEGRAM_CHANNEL_ID || PERSONAL_CHAT_ID).trim();
const SITE_URL = 'https://my-keiba-beta.vercel.app';

const mode = process.argv[2] || 'preview'; // 'preview' 또는 'result'

function getKstTodayStr() {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const yyyy = kst.getUTCFullYear();
  const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kst.getUTCDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

function formatDateKor(yyyymmdd) {
  if (!yyyymmdd || yyyymmdd.length !== 8) return yyyymmdd;
  return `${yyyymmdd.slice(0, 4)}년 ${Number(yyyymmdd.slice(4, 6))}월 ${Number(yyyymmdd.slice(6, 8))}일`;
}

async function sendTelegram(chatId, text) {
  if (!BOT_TOKEN || !chatId) {
    console.log('\n[텔레그램 미설정 - 콘솔 출력 미리보기]\n' + text);
    return;
  }
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
  const data = await res.json();
  if (!data.ok) {
    console.error('텔레그램 전송 실패:', data.description);
  } else {
    console.log(`텔레그램 전송 성공 (chat_id: ${chatId})`);
  }
}

async function generatePreviewReport() {
  const today = getKstTodayStr();
  const { data: rows, error } = await supabase
    .from('upcoming_races')
    .select('*')
    .gte('race_date', today)
    .order('race_date', { ascending: true })
    .order('race_no', { ascending: true });

  if (error || !rows || rows.length === 0) {
    console.log('예정된 경주 데이터가 없습니다.');
    return;
  }

  const targetDate = rows[0].race_date;
  const dayRows = rows.filter((r) => r.race_date === targetDate);

  const raceMap = new Map();
  for (const r of dayRows) {
    const key = `${r.meet}_${r.race_no}`;
    if (!raceMap.has(key)) raceMap.set(key, []);
    raceMap.get(key).push(r);
  }

  const strongPicks = [];
  const darkHorses = [];

  for (const [, runners] of raceMap.entries()) {
    runners.sort((a, b) => b.ai_score - a.ai_score);
    const top1 = runners[0];
    const top2 = runners[1];
    const gap = top2 ? Number((top1.ai_score - top2.ai_score).toFixed(1)) : 0;

    if (top1 && gap >= 8) {
      strongPicks.push({ ...top1, gap });
    }

    for (const cand of runners.slice(1, 5)) {
      if (
        cand.reason &&
        (cand.reason.includes('상위 스피드') || cand.reason.includes('감량')) &&
        cand.ai_score >= 42
      ) {
        darkHorses.push(cand);
        break;
      }
    }
  }

  strongPicks.sort((a, b) => b.gap - a.gap);
  darkHorses.sort((a, b) => b.ai_score - a.ai_score);

  const dateLabel = formatDateKor(targetDate);
  const meetsInDay = Array.from(new Set(dayRows.map((r) => r.meet))).join(' · ');

  // 1. 공개 채널 / 카톡방 배포용 핵심 요약 리포트
  const lines = [
    `🐎 [MY-KEIBA] ${dateLabel} (${meetsInDay}) AI 경마 분석 픽`,
    `📊 한국마사회 3개년(76,638건) 실전 데이터 + 최신성 가중치 분석`,
    ``,
    `🔥 단승 강력추천 (점수 격차 우위)`,
  ];

  strongPicks.slice(0, 4).forEach((p) => {
    lines.push(`• ${p.meet} ${p.race_no}R (${p.distance}m) : ${p.gate_no}번 ${p.horse_name} (${p.ai_score}점 / +${p.gap}점차)`);
  });

  lines.push(``);
  lines.push(`⚡ 고배당 주의 AI 포착 복병마`);
  darkHorses.slice(0, 4).forEach((d) => {
    lines.push(`• ${d.meet} ${d.race_no}R : ${d.gate_no}번 ${d.horse_name} (${d.ai_score}점)`);
  });

  lines.push(``);
  lines.push(`🔗 서울·부산경남·제주 전 경주 AI 스코어링 무료 확인`);
  lines.push(`${SITE_URL}`);
  lines.push(`※ 과거 공공데이터 통계 기반 참고용 분석 도구입니다.`);

  const channelMsg = lines.join('\n');
  await sendTelegram(CHANNEL_CHAT_ID, channelMsg);

  // 2. Threads(스레드) 자동 발행 (본문 + 첫 번째 댓글 링크)
  const samplePick = strongPicks[0] || dayRows[0];
  const raceDetailUrl = `${SITE_URL}/race/${targetDate}/${encodeURIComponent(samplePick.meet)}/${samplePick.race_no}`;

  const threadsBody = [
    `한국마사회 3개년(2024~2026) 76,638건 실전 데이터에 최신성 가중치를 적용해 분석한 ${dateLabel} 경마 AI 픽 업데이트 완료! 🐎`,
    ``,
    `오늘 데이터에서 포착된 핵심 축마:`,
    ...strongPicks.slice(0, 3).map((p) => `• ${p.meet} ${p.race_no}경주: ${p.gate_no}번 ${p.horse_name} (${p.ai_score}점)`),
    ``,
    `감 대신 7.6만 건 통계 데이터로 이번 주 흐름 체크해 보세요. 전 경주 분석표와 고배당 복병마는 첫 댓글 링크로 무료로 열어둡니다 👇`,
  ].join('\n');

  const threadsReply = [
    `📊 ${dateLabel} 전 경주 AI 분석표 & 복병마 무료 확인`,
    `${SITE_URL}`,
    ``,
    `🔍 주요 경주 상세 스코어 바로가기`,
    `${raceDetailUrl}`,
  ].join('\n');

  try {
    await postToThreads({ text: threadsBody, replyText: threadsReply });
  } catch (err) {
    console.error('[Threads] 자동 발행 오류:', err.message);
  }

  // 3. 개인 텔레그램으로 네이버 블로그 복붙용 원고 발송
  if (PERSONAL_CHAT_ID) {
    const snsPack = [
      `📋 [복붙용 네이버 블로그 홍보 원고 - ${dateLabel}]`,
      ``,
      `제목: ${dateLabel} ${meetsInDay} 경마 예상 AI 분석 및 고배당 복병마 추천 (마사회 76,638건 데이터)`,
      `본문 요약 링크: ${raceDetailUrl}`,
      `메인 무료 웹앱: ${SITE_URL}`,
    ].join('\n');

    await sendTelegram(PERSONAL_CHAT_ID, snsPack);
  }
}

async function generateResultReport() {
  const { data: logs, error } = await supabase
    .from('prediction_logs')
    .select('*')
    .not('actual_rank', 'is', null)
    .order('race_date', { ascending: false })
    .limit(600);

  if (error || !logs || logs.length === 0) {
    console.log('채점 완료된 검증 로그가 없습니다.');
    return;
  }

  const top1Logs = logs.filter((l) => l.predicted_rank === 1);
  const totalRaces = top1Logs.length;
  const winHits = top1Logs.filter((l) => l.is_win_hit).length;
  const placeHits = top1Logs.filter((l) => l.is_place_hit).length;

  const raceWinners = new Set(
    logs.filter((l) => l.actual_rank === 1).map((l) => `${l.race_date}_${l.meet}_${l.race_no}`)
  );

  const winRate = totalRaces > 0 ? ((winHits / totalRaces) * 100).toFixed(1) : '0.0';
  const placeRate = totalRaces > 0 ? ((placeHits / totalRaces) * 100).toFixed(1) : '0.0';
  const top3WinRate = totalRaces > 0 ? ((raceWinners.size / totalRaces) * 100).toFixed(1) : '0.0';

  const latestDate = top1Logs[0]?.race_date || '';
  const recentWinPicks = top1Logs
    .filter((l) => l.race_date === latestDate && l.is_win_hit)
    .slice(0, 5);

  const threadsResultBody = [
    `📈 [MY-KEIBA] AI 경마 예측기 실전 적중 검증표 리포트`,
    `기준: 한국마사회 3개년(76,638건) 데이터 + 최신성 가중치 모델`,
    ``,
    `✅ 누적 ${totalRaces}경주 투명 검증 성적`,
    `• AI 추천 TOP 3 내 우승마 포함률: ${top3WinRate}%`,
    `• AI 1순위 연승(3위 내) 입상률: ${placeRate}%`,
    `• AI 1순위 단승(1착) 적중률: ${winRate}%`,
  ];

  if (recentWinPicks.length > 0) {
    threadsResultBody.push(``);
    threadsResultBody.push(`🏆 최근 경마일(${formatDateKor(latestDate)}) 1순위 단승 적중 내역`);
    recentWinPicks.forEach((w) => {
      threadsResultBody.push(`• ${w.meet} ${w.race_no}R : ${w.gate_no}번 ${w.horse_name} (1착 적중)`);
    });
  }

  const telegramLines = [
    ...threadsResultBody,
    ``,
    `📋 조작 없는 사전 예측 기록 & 전체 검증표 확인`,
    `${SITE_URL}`,
  ];

  await sendTelegram(CHANNEL_CHAT_ID, telegramLines.join('\n'));

  // Threads 주말 성적표 자동 발행 (본문 + 첫 번째 댓글 링크)
  try {
    await postToThreads({
      text: threadsResultBody.join('\n'),
      replyText: `📋 조작 없는 사전 예측 기록 & 전체 검증표 확인\n${SITE_URL}`,
    });
  } catch (err) {
    console.error('[Threads] 주간 성적표 발행 오류:', err.message);
  }
}

async function main() {
  if (mode === 'result') {
    await generateResultReport();
  } else {
    await generatePreviewReport();
  }
}

main();
