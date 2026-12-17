import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../lib/api/client";
import type { LevelInfo } from "./useMe";

export type SetTiming = {
  setIndex: number;
  startedAt: string;
  endedAt: string;
};

export type ApiSessionLogDetail = {
  id: string;
  exerciseId: string;
  sortOrder: number;
  completed: boolean;
  targetSets: number | null;
  targetReps: number | null;
  targetWeight: number | null;
  targetDurationSeconds: number | null;
  targetPace: string | null;
  actualSets: number | null;
  actualReps: number | null;
  actualWeight: number | null;
  actualDurationSeconds: number | null;
  actualPace: string | null;
  setTimings: SetTiming[] | null;
  // 같은 종목을 가장 최근에 기록한 세션의 actualWeight — 기록이 없으면 null(유산소는 항상 null).
  lastWeight: number | null;
};

// 세션을 COMPLETED로 바꾸는 PATCH 응답에만 오는 경험치 결과(그 외에는 null).
// earnedXp = after.totalXp - before.totalXp = baseXp + bonusXp. 0이면 zeroReason에 이유가 온다.
export type SessionXpResult = {
  earnedXp: number;
  baseXp: number;
  bonusXp: number;
  // 부분 수행(완료 체크 없이 기록된 수행량만 인정) 여부. 구버전 서버 응답에는 없으므로 false로 간주한다.
  partial?: boolean;
  zeroReason: "DAILY_LIMIT" | "NO_COMPLETED_LOG" | null;
  before: LevelInfo;
  after: LevelInfo;
};

export type ApiSessionDetail = {
  id: string;
  date: string;
  templateId: string | null;
  // ABANDONED: 서버가 자정을 넘긴 진행중 세션을 자동으로 바꾸는 "중단" 상태
  status: "SCHEDULED" | "IN_PROGRESS" | "COMPLETED" | "ABANDONED";
  logs: ApiSessionLogDetail[];
  perceivedDifficulty: number | null;
  title: string;
  xp?: SessionXpResult | null;
};

export function useSession(id: string | undefined) {
  return useQuery({
    queryKey: ["sessions", id],
    queryFn: async () => (await apiClient.get<ApiSessionDetail>(`/api/v1/sessions/${id}`)).data,
    enabled: !!id,
    retry: false,
  });
}

export function useCreateSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: { date: string; templateId?: string | null }) =>
      (await apiClient.post<ApiSessionDetail>("/api/v1/sessions", payload)).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["upcomingSessions"] });
      queryClient.invalidateQueries({ queryKey: ["sessionHistory"] });
    },
  });
}

// 세션 삭제 — 예정된(SCHEDULED) 운동 예약 취소용
export function useDeleteSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string) => {
      await apiClient.delete(`/api/v1/sessions/${sessionId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["upcomingSessions"] });
      queryClient.invalidateQueries({ queryKey: ["sessionHistory"] });
      // 완료된 기록 삭제 시에도 홈 화면 통계가 갱신되어야 한다 (usePatchSession과 동일한 이유).
      queryClient.invalidateQueries({ queryKey: ["lifetimeStats"] });
      queryClient.invalidateQueries({ queryKey: ["monthlyCurrent"] });
      queryClient.invalidateQueries({ queryKey: ["weeklyCurrent"] });
      queryClient.invalidateQueries({ queryKey: ["dailyAnalysis"] });
      queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

export type SessionLogUpdateItem = {
  logId: string;
  exerciseId: string;
  sortOrder: number;
  targetSets?: number;
  targetReps?: number;
  targetWeight?: number;
  targetDurationSeconds?: number;
  targetPace?: string;
};

export type SessionAddItem = {
  exerciseId: string;
  sortOrder: number;
  targetSets?: number;
  targetReps?: number;
  targetWeight?: number;
  targetDurationSeconds?: number;
  targetPace?: string;
};

export function usePatchSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      sessionId,
      ...payload
    }: {
      sessionId: string;
      status?: "SCHEDULED" | "IN_PROGRESS" | "COMPLETED";
      date?: string;
      perceivedDifficulty?: number;
      addItems?: SessionAddItem[];
      updateItems?: SessionLogUpdateItem[];
      removeLogIds?: string[];
    }) => (await apiClient.patch<ApiSessionDetail>(`/api/v1/sessions/${sessionId}`, payload)).data,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["sessions", variables.sessionId] });
      queryClient.invalidateQueries({ queryKey: ["upcomingSessions"] });
      queryClient.invalidateQueries({ queryKey: ["sessionHistory"] });
      // 운동 완료(COMPLETED) 시 홈 화면 통계(총 운동일/총 운동시간/이번 주 운동일/이번 달 근육군 집중도)가
      // 탭이 언마운트되지 않아 갱신되지 않던 문제 — 관련 캐시도 함께 무효화한다.
      queryClient.invalidateQueries({ queryKey: ["lifetimeStats"] });
      queryClient.invalidateQueries({ queryKey: ["monthlyCurrent"] });
      queryClient.invalidateQueries({ queryKey: ["weeklyCurrent"] });
      queryClient.invalidateQueries({ queryKey: ["dailyAnalysis"] });
      queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

export type SessionHistoryPage = {
  content: ApiSessionDetail[];
  hasNext: boolean;
  nextCursor: string | null;
};

const SESSION_HISTORY_PAGE_SIZE = 20;

// "기록" 탭의 지난 기록 목록용 — 커서 기반 무한스크롤(date DESC, 동일 date는 id DESC).
// 오늘 시작했지만 아직 SCHEDULED인 세션은 templates.tsx에서 상태로 걸러내서
// "예정된 운동" 쪽과 겹치지 않게 한다(오늘 이미 완료/진행한 세션은 여기 나와야 함).
export function useSessionHistory() {
  return useInfiniteQuery({
    queryKey: ["sessionHistory"],
    queryFn: async ({ pageParam }) => {
      const { data } = await apiClient.get<SessionHistoryPage>("/api/v1/sessions", {
        params: { size: SESSION_HISTORY_PAGE_SIZE, cursor: pageParam },
      });
      return data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => (lastPage.hasNext ? lastPage.nextCursor ?? undefined : undefined),
  });
}

export function usePatchSessionLog() {
  return useMutation({
    mutationFn: async ({
      sessionId,
      logId,
      ...payload
    }: {
      sessionId: string;
      logId: string;
      completed?: boolean;
      actualSets?: number;
      actualReps?: number;
      actualWeight?: number;
      actualDurationSeconds?: number;
      actualPace?: string;
      setTimings?: SetTiming[];
    }) =>
      (
        await apiClient.patch<ApiSessionLogDetail>(
          `/api/v1/sessions/${sessionId}/logs/${logId}`,
          payload
        )
      ).data,
  });
}
