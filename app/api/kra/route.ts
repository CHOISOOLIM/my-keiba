import { NextResponse } from 'next/server';

// 공공데이터포털(apis.data.go.kr)이 해외 서버(GitHub Actions 등)의 접속을 자주 끊어서,
// 서울 리전(vercel.json regions: icn1)에서 도는 이 함수가 대신 한국마사회 API를 불러 준다.
// GitHub Actions는 x-kra-key 헤더에 같은 KRA_API_KEY를 보내야 한다.
export const maxDuration = 60;

const ENDPOINT = /^API\d+(_\d+)?\/[A-Za-z]+(_\d+)?$/;
const PARAM = /^[A-Za-z_]+$/;

function decode(v: string) {
  try {
    return decodeURIComponent(v.trim());
  } catch {
    return v.trim();
  }
}

export async function GET(request: Request) {
  const envKey = process.env.KRA_API_KEY?.trim();
  const sent = request.headers.get('x-kra-key');
  if (!envKey || !sent || decode(sent) !== decode(envKey)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const endpoint = searchParams.get('endpoint') || '';
  if (!ENDPOINT.test(endpoint)) {
    return NextResponse.json({ error: 'bad endpoint' }, { status: 400 });
  }

  const q = new URLSearchParams();
  for (const [k, v] of searchParams) {
    if (k === 'endpoint' || k.toLowerCase() === 'servicekey') continue;
    if (!PARAM.test(k)) continue;
    q.set(k, v);
  }
  // 키는 이 서버의 환경변수 값을 쓴다 (원래 스크립트처럼 그대로 붙인다).
  const url = `https://apis.data.go.kr/B551015/${endpoint}?ServiceKey=${envKey}&${q.toString()}`;

  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(25000) });
    const body = await res.text();
    return new NextResponse(body, {
      status: res.status,
      headers: { 'content-type': res.headers.get('content-type') || 'application/json; charset=utf-8' },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'fetch failed';
    console.error('[kra-proxy] 공공데이터포털 호출 실패:', message);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
