import sodium from "libsodium-wrappers";

const THREADS_TOKEN = process.env.THREADS_ACCESS_TOKEN;
const GH_PAT = process.env.GH_PAT;
const REPO = process.env.GITHUB_REPOSITORY; // 예: CHOISOOLIM/my-keiba

async function refreshAndSaveToken() {
  if (!THREADS_TOKEN || !GH_PAT || !REPO) {
    throw new Error("필수 환경변수(THREADS_ACCESS_TOKEN, GH_PAT, GITHUB_REPOSITORY)가 누락되었습니다.");
  }

  // 1. Threads 장기 토큰 60일 연장 호출
  const url = new URL("https://graph.threads.net/refresh_access_token");
  url.searchParams.set("grant_type", "th_refresh_token");
  url.searchParams.set("access_token", THREADS_TOKEN);

  const res = await fetch(url);
  const data = await res.json();
  if (!data.access_token) {
    throw new Error(`Threads 토큰 갱신 실패: ${JSON.stringify(data)}`);
  }
  const newToken = data.access_token;
  console.log(`[Threads] 토큰 갱신 성공 (유효기간: ${Math.round((data.expires_in || 0) / 86400)}일)`);

  // 2. GitHub Repository Public Key 조회
  const ghHeaders = {
    Authorization: `Bearer ${GH_PAT}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const keyRes = await fetch(`https://api.github.com/repos/${REPO}/actions/secrets/public-key`, {
    headers: ghHeaders,
  });
  const keyData = await keyRes.json();
  if (!keyData.key || !keyData.key_id) {
    throw new Error(`GitHub Public Key 조회 실패: ${JSON.stringify(keyData)}`);
  }

  // 3. Libsodium 암호화 후 THREADS_ACCESS_TOKEN 시크릿 덮어쓰기
  await sodium.ready;
  const binKey = sodium.from_base64(keyData.key, sodium.base64_variants.ORIGINAL);
  const binSec = sodium.from_string(newToken);
  const encBytes = sodium.crypto_box_seal(binSec, binKey);
  const encryptedValue = sodium.to_base64(encBytes, sodium.base64_variants.ORIGINAL);

  const updateRes = await fetch(
    `https://api.github.com/repos/${REPO}/actions/secrets/THREADS_ACCESS_TOKEN`,
    {
      method: "PUT",
      headers: { ...ghHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        encrypted_value: encryptedValue,
        key_id: keyData.key_id,
      }),
    }
  );

  if (!updateRes.ok) {
    const errText = await updateRes.text();
    throw new Error(`GitHub Secret 업데이트 실패 (${updateRes.status}): ${errText}`);
  }
  console.log("[GitHub] THREADS_ACCESS_TOKEN 시크릿 자동 업데이트 완료");
}

refreshAndSaveToken().catch((err) => {
  console.error(err);
  process.exit(1);
});
