// 네이버 로그인은 인가 코드 방식이다. 앱은 코드만 받고, 토큰 교환은 시크릿을 가진 서버가 한다.
// 네이버 콘솔이 앱 주소를 콜백으로 받지 않아서, 서버의 https 주소를 거쳐 앱으로 돌아온다.
export const NAVER_REDIRECT_URI = "https://d2x91gr9oekfgj.cloudfront.net/api/v1/auth/naver/callback";
export const NAVER_APP_CALLBACK = "com.younghoon.swayt://naver-callback";

export function buildNaverAuthorizeUrl(clientId: string, state: string): string {
  const params = { response_type: "code", client_id: clientId, redirect_uri: NAVER_REDIRECT_URI, state };
  const query = Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return `https://nid.naver.com/oauth2.0/authorize?${query}`;
}

export type NaverCallbackResult =
  | { type: "success"; code: string }
  | { type: "cancel" }
  | { type: "error"; reason: string };

export function parseNaverCallback(url: string, expectedState: string): NaverCallbackResult {
  const [base, query = ""] = url.split("#")[0].split("?");
  if (base !== NAVER_APP_CALLBACK) return { type: "error", reason: "unexpected_url" };

  const params: Record<string, string> = {};
  for (const pair of query.split("&")) {
    const [key, value = ""] = pair.split("=");
    if (key) params[key] = decodeURIComponent(value.replace(/\+/g, " "));
  }
  // state 대조가 먼저다. 내가 시작하지 않은 응답은 코드든 오류든 믿지 않는다(CSRF 방지).
  if (params.state !== expectedState) return { type: "error", reason: "state_mismatch" };
  if (params.error === "access_denied") return { type: "cancel" };
  if (params.error) return { type: "error", reason: params.error };
  if (!params.code) return { type: "error", reason: "missing_code" };
  return { type: "success", code: params.code };
}
