import { NextResponse } from 'next/server';

// 한국 경마 서비스 종료 (2026-12): 데이터 수집과 예측을 더 이상 하지 않는다.
export async function GET() {
  return NextResponse.json({ error: '서비스가 종료되었습니다.' }, { status: 410 });
}
