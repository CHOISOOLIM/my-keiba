const THREADS_API = "https://graph.threads.net/v1.0";

export async function postToThreads({ text, replyText }) {
  const token = process.env.THREADS_ACCESS_TOKEN;
  if (!token) {
    console.log("[Threads] THREADS_ACCESS_TOKEN 미설정으로 발행을 건너뜁니다.");
    return null;
  }

  // 1. 본문 미디어 컨테이너 생성
  const createRes = await fetch(`${THREADS_API}/me/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      media_type: "TEXT",
      text,
      access_token: token,
    }),
  });
  const createData = await createRes.json();
  if (!createData.id) {
    throw new Error(`Threads 본문 컨테이너 생성 실패: ${JSON.stringify(createData)}`);
  }

  await new Promise((r) => setTimeout(r, 7000));

  // 2. 본문 발행
  const pubRes = await fetch(`${THREADS_API}/me/threads_publish`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      creation_id: createData.id,
      access_token: token,
    }),
  });
  const pubData = await pubRes.json();
  if (!pubData.id) {
    throw new Error(`Threads 본문 발행 실패: ${JSON.stringify(pubData)}`);
  }
  console.log(`[Threads] 본문 발행 완료 (ID: ${pubData.id})`);

  // 3. 첫 번째 댓글(링크 등) 발행
  if (replyText) {
    await new Promise((r) => setTimeout(r, 5000));
    const replyCreateRes = await fetch(`${THREADS_API}/me/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        media_type: "TEXT",
        text: replyText,
        reply_to_id: pubData.id,
        access_token: token,
      }),
    });
    const replyCreateData = await replyCreateRes.json();
    if (replyCreateData.id) {
      await new Promise((r) => setTimeout(r, 5000));
      await fetch(`${THREADS_API}/me/threads_publish`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          creation_id: replyCreateData.id,
          access_token: token,
        }),
      });
      console.log("[Threads] 첫 번째 댓글 발행 완료");
    }
  }

  return pubData.id;
}
