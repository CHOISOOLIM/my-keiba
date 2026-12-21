export default function Home() {
  return (
    <main className="min-h-screen flex items-center justify-center px-6 py-16">
      <div className="w-full max-w-lg">
        <p className="text-sm font-bold text-amber-400">MY-KEIBA</p>
        <h1 className="mt-3 text-3xl font-bold leading-snug break-keep">
          한국 경마 분석 서비스를 종료했습니다
        </h1>
        <p className="mt-5 leading-7 text-slate-300 break-keep">
          서울·부산경남·제주 경마 예측과 결과 업데이트를 2026년 12월에 마쳤습니다. 그동안
          이용해 주셔서 감사합니다.
        </p>
        <p className="mt-3 leading-7 text-slate-300 break-keep">
          일본 중앙경마(JRA) 분석은 MY-KEIBA JP에서 계속합니다.
        </p>
        <a
          href="https://my-keiba-jp.vercel.app"
          className="mt-8 inline-block rounded-lg bg-amber-400 px-5 py-3 font-bold text-slate-950 hover:bg-amber-300"
        >
          MY-KEIBA JP 보기
        </a>
      </div>
    </main>
  );
}
