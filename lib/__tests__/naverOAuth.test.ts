import { NAVER_APP_CALLBACK, NAVER_REDIRECT_URI, buildNaverAuthorizeUrl, parseNaverCallback } from "../auth/naverOAuth";

describe("buildNaverAuthorizeUrl", () => {
  it("코드 방식 인증 주소를 만든다", () => {
    const url = buildNaverAuthorizeUrl("id 1", "abc-123");
    expect(url.startsWith("https://nid.naver.com/oauth2.0/authorize?")).toBe(true);
    expect(url).toContain("response_type=code");
    expect(url).toContain("client_id=id%201");
    expect(url).toContain(`redirect_uri=${encodeURIComponent(NAVER_REDIRECT_URI)}`);
    expect(url).toContain("state=abc-123");
  });
});

describe("parseNaverCallback", () => {
  const callback = (query: string) => `${NAVER_APP_CALLBACK}?${query}`;

  it("state가 같으면 코드를 돌려준다", () => {
    expect(parseNaverCallback(callback("code=a%20b&state=s1"), "s1")).toEqual({ type: "success", code: "a b" });
  });

  it("state가 다르거나 없으면 코드를 버린다", () => {
    expect(parseNaverCallback(callback("code=c&state=other"), "s1")).toEqual({ type: "error", reason: "state_mismatch" });
    expect(parseNaverCallback(callback("code=c"), "s1")).toEqual({ type: "error", reason: "state_mismatch" });
  });

  it("사용자가 동의를 거절하면 취소로 본다", () => {
    expect(parseNaverCallback(callback("error=access_denied&error_description=x&state=s1"), "s1")).toEqual({ type: "cancel" });
  });

  it("그 밖의 오류와 코드 누락은 실패로 본다", () => {
    expect(parseNaverCallback(callback("error=server_error&state=s1"), "s1")).toEqual({ type: "error", reason: "server_error" });
    expect(parseNaverCallback(callback("state=s1"), "s1")).toEqual({ type: "error", reason: "missing_code" });
  });

  it("다른 주소로 돌아온 결과는 받지 않는다", () => {
    expect(parseNaverCallback("com.younghoon.swayt://other?code=c&state=s1", "s1")).toEqual({ type: "error", reason: "unexpected_url" });
  });
});
