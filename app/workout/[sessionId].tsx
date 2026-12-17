import { CircleCheck, Minus, Plus } from "lucide-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Animated,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppAlertModal } from "../../components/AppAlertModal";
import { AppToast, AppToastData } from "../../components/AppToast";
import { AppText } from "../../components/AppText";
import { BigNumber } from "../../components/ui/BigNumber";
import { NumberStepper } from "../../components/ui/NumberStepper";
import { PressableScale } from "../../components/ui/PressableScale";
import { PrimaryButton } from "../../components/ui/PrimaryButton";
import { QuietButton } from "../../components/ui/QuietButton";
import { SCREEN_HORIZONTAL_MARGIN } from "../../constants/layout";
import { colors, radius, space, type } from "../../constants/theme";
import { stepReps, stepWeight } from "../../lib/format/stepper";
import { hapticSetComplete, hapticSetStart, hapticWorkoutFinish } from "../../lib/haptics";
import { completedSetCount } from "../../lib/session/setProgress";
import { KeyboardDismissView, keyboardScrollProps } from "../../components/KeyboardDismissView";
import { appAlert } from "../../lib/alert";
import { getKoreanApiErrorMessage } from "../../lib/api/planLimit";
import { hasLogRecord } from "../../lib/session/logRecord";
import { loadScheduledOrigin } from "../../lib/session/scheduledOrigin";
import { sanitizeWeightInput } from "../../lib/format/numberInput";
import { cancelAllSetTimerReminders, cancelSetTimerReminder, scheduleSetTimerReminder } from "../../lib/notifications";
import { useSingleTapNavigate } from "../../lib/navigation/useSingleTapNavigate";
import { isBodyweightExercise } from "../../constants/exercises";
import { ApiExercise, formatExerciseName, isCardioExercise, useExerciseMap } from "../../hooks/api/useExercises";
import { ApiSessionDetail, useSession, useDeleteSession, usePatchSession, usePatchSessionLog } from "../../hooks/api/useSessions";
import { getTodayKstISODate } from "../../hooks/api/useUpcomingSessions";
import { ApiTemplate, useTemplate } from "../../hooks/api/useTemplates";
import {
  ActualField,
  ExerciseLog,
  SetRecord,
  SetTiming,
  runningElapsedSeconds,
  settleRunningTimers,
  useWorkoutSessionStore,
} from "../../store/workoutSessionStore";

// 토스트와 "운동 종료" 버튼 사이 간격 — 펄스(scale 1.06, 위로 약 1.5pt 확대)보다 충분히 크다.
const TOAST_GAP = 16;

// 운동 하나의 목표를 모두 채웠는지 — "완료로 표시" 버튼의 톤 결정에 쓴다.
// 유산소는 목표 시간(없으면 기록이 있는지), 근력 운동은 목표 세트 수 기준이다.
function isLogTargetReached(log: ExerciseLog, isCardio: boolean): boolean {
  if (isCardio) {
    const actual = Number(log.actualDurationSeconds) || 0;
    return log.targetDurationSeconds > 0 ? actual >= log.targetDurationSeconds : actual > 0;
  }
  return (Number(log.actualSets) || 0) >= log.targetSets;
}

// 로그 PATCH 본문 구성(완료 표시/종료 직전 flush 공용). completed는 넣지 않고 호출 쪽에서 붙인다.
// CARDIO 로그는 sets/reps/weight/setTimings가 채워져 있으면 서버가 예외를 던지므로
// (백엔드 검증 규칙) actualDurationSeconds만 보낸다.
// 맨몸 종목은 입력란이 없어도 STRENGTH 세트 규칙상 weight=0을 항상 보낸다.
// emptyWeightAsZero: 입력이 없을 때 weight를 undefined 대신 0으로 보낼지(flush용).
function buildLogPayload(
  log: ExerciseLog,
  isCardio: boolean,
  isBodyweight: boolean,
  emptyWeightAsZero = false
) {
  if (isCardio) {
    return {
      actualDurationSeconds: log.actualDurationSeconds ? Number(log.actualDurationSeconds) : undefined,
    };
  }
  return {
    actualSets: log.actualSets ? Number(log.actualSets) : undefined,
    actualReps: log.actualReps ? Number(log.actualReps) : undefined,
    actualWeight: isBodyweight
      ? 0
      : log.actualWeight
        ? Number(log.actualWeight)
        : emptyWeightAsZero
          ? 0
          : undefined,
    setTimings: log.setTimings,
  };
}

// 세션 조회가 실패했는데(삭제된 세션 등) templateId조차 없는 극히 드문 경우를 위한
// 최후의 fallback — 화면이 완전히 빈 채로 렌더링되는 것만 방지한다.
const FALLBACK_LOGS: ExerciseLog[] = [
  {
    id: "1",
    exerciseId: "e1",
    name: "벤치프레스",
    sortOrder: 0,
    targetSets: 4,
    targetReps: 10,
    targetWeight: 60,
    targetDurationSeconds: 0,
    actualSets: "0",
    actualReps: "10",
    actualWeight: "60",
    actualDurationSeconds: "0",
    completed: false,
    setTimings: [],
    durationStartedAt: null,
    setStartedAt: null,
    setReminderId: null,
  },
];

function buildLogsFromApiTemplate(
  template: ApiTemplate,
  exerciseMap: Map<string, ApiExercise>
): ExerciseLog[] {
  return template.items.map((item, index) => {
    const exercise = exerciseMap.get(item.exerciseId);
    return {
      id: item.id,
      exerciseId: item.exerciseId,
      name: exercise ? formatExerciseName(exercise) : "알 수 없는 운동",
      sortOrder: index,
      targetSets: item.targetSets ?? 0,
      targetReps: item.targetReps ?? 0,
      targetWeight: item.targetWeight ?? 0,
      targetDurationSeconds: item.targetDurationSeconds ?? 0,
      // 계획과 같으면 그대로 두고, 다르면 고쳐 쓰게 목표값으로 미리 채워둔다.
      actualSets: "0",
      actualReps: String(item.targetReps ?? 0),
      actualWeight: isBodyweightExercise(exercise) ? "0" : String(item.targetWeight ?? 0),
      actualDurationSeconds: "0",
      completed: false,
      setTimings: [],
      durationStartedAt: null,
      setStartedAt: null,
      setReminderId: null,
      isCardio: isCardioExercise(exercise),
    };
  });
}

// 실제 백엔드 세션 응답을 화면 로컬 상태로 변환. logId를 그대로 써서
// PATCH .../logs/{logId} 호출 시 서버 로그와 매칭시킨다.
function buildLogsFromApiSession(
  session: ApiSessionDetail,
  exerciseMap: Map<string, ApiExercise>
): ExerciseLog[] {
  return session.logs
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((log) => {
      const exercise = exerciseMap.get(log.exerciseId);
      return {
        id: log.id,
        exerciseId: log.exerciseId,
        name: exercise ? formatExerciseName(exercise) : "알 수 없는 운동",
        sortOrder: log.sortOrder,
        targetSets: log.targetSets ?? 0,
        targetReps: log.targetReps ?? 0,
        targetWeight: log.targetWeight ?? 0,
        targetDurationSeconds: log.targetDurationSeconds ?? 0,
        actualSets: log.actualSets != null ? String(log.actualSets) : "0",
        actualReps: log.actualReps != null ? String(log.actualReps) : String(log.targetReps ?? 0),
        // 이 세션에서 아직 무게를 입력 안 했으면(actualWeight 없음) 직전에 기록한 무게를
        // 우선 채워준다 — 없으면 기존처럼 목표 무게로 채운다.
        actualWeight: isBodyweightExercise(exercise)
          ? "0"
          : log.actualWeight != null
            ? String(log.actualWeight)
            : String(log.lastWeight ?? log.targetWeight ?? 0),
        actualDurationSeconds: log.actualDurationSeconds != null ? String(log.actualDurationSeconds) : "0",
        completed: log.completed,
        setTimings: log.setTimings ?? [],
        durationStartedAt: null,
        setStartedAt: null,
        setReminderId: null,
        isCardio: isCardioExercise(exercise),
      };
    });
}

// 운동 목록 정렬 우선순위 — 진행중(세트 하나라도 기록됨, 유산소는 측정 시간 있음) > 대기(아직 손 안 댐) > 완료.
function logListPriority(log: ExerciseLog): number {
  if (log.completed) return 2;
  if (log.setTimings.length > 0 || Number(log.actualDurationSeconds) > 0) return 0;
  return 1;
}

export default function WorkoutSessionScreen() {
  const { sessionId, templateId } = useLocalSearchParams<{
    sessionId: string;
    templateId?: string;
  }>();
  const router = useRouter();

  const queryClient = useQueryClient();
  // 빈 세션을 서버에서 삭제한 뒤엔 상세 조회를 끈다 — 삭제된 id를 다시 조회해 404가 나지 않게 한다.
  const [sessionGone, setSessionGone] = useState(false);
  const { data: apiSession, isError: sessionFetchFailed } = useSession(sessionGone ? undefined : sessionId);
  const { data: fallbackTemplate } = useTemplate(templateId);
  const exerciseMap = useExerciseMap();
  const patchSession = usePatchSession();
  const patchSessionLog = usePatchSessionLog();
  const deleteSession = useDeleteSession();
  // 예정된 운동 화면에서 시작한 세션인지(예약 출신) — 빈 세션 종료 시 예약 유지 여부 판단에 쓴다.
  const scheduledOriginSessionId = useWorkoutSessionStore((state) => state.scheduledOriginSessionId);

  const storedSessionId = useWorkoutSessionStore((state) => state.sessionId);
  const isRealSession = useWorkoutSessionStore((state) => state.isRealSession);
  const logs = useWorkoutSessionStore((state) => state.logs);
  const expandedId = useWorkoutSessionStore((state) => state.expandedId);
  const startSession = useWorkoutSessionStore((state) => state.startSession);
  const appendLogs = useWorkoutSessionStore((state) => state.appendLogs);
  const setXpResult = useWorkoutSessionStore((state) => state.setXpResult);
  const setExpandedId = useWorkoutSessionStore((state) => state.setExpandedId);
  const updateField = useWorkoutSessionStore((state) => state.updateField);
  const adjustActualSets = useWorkoutSessionStore((state) => state.adjustActualSets);
  const setTargetSets = useWorkoutSessionStore((state) => state.setTargetSets);
  const recordSetTiming = useWorkoutSessionStore((state) => state.recordSetTiming);
  const startDuration = useWorkoutSessionStore((state) => state.startDuration);
  const stopDuration = useWorkoutSessionStore((state) => state.stopDuration);
  const startSet = useWorkoutSessionStore((state) => state.startSet);
  const setSetReminderId = useWorkoutSessionStore((state) => state.setSetReminderId);
  const settleLogTimers = useWorkoutSessionStore((state) => state.settleLogTimers);
  const settleAllTimers = useWorkoutSessionStore((state) => state.settleAllTimers);
  const completeLog = useWorkoutSessionStore((state) => state.completeLog);
  const uncompleteLog = useWorkoutSessionStore((state) => state.uncompleteLog);
  const handleAddExercisePress = useSingleTapNavigate(() =>
    router.push({ pathname: "/routines/exercise-picker", params: { sessionId } })
  );

  // 저장된 진행 중 기록 복원이 끝나기 전에 서버 데이터로 새로 조립하면 복원본을 덮어쓴다.
  // 복원은 앱 시작 직후 끝나지만, 알림 탭 등으로 이 화면에 바로 들어오는 경우를 대비해 기다린다.
  const [storeHydrated, setStoreHydrated] = useState(() => useWorkoutSessionStore.persist.hasHydrated());
  useEffect(() => {
    if (storeHydrated) return;
    return useWorkoutSessionStore.persist.onFinishHydration(() => setStoreHydrated(true));
  }, [storeHydrated]);

  useEffect(() => {
    if (!storeHydrated) return;
    if (sessionId === useWorkoutSessionStore.getState().sessionId) return;
    // 실제 세션 조회가 성공하면 그 데이터로, 실패(404 등 — 삭제된 세션이나
    // 개발 중 남은 잘못된 링크)하면 templateId로 실제 템플릿을 다시 조립해서 폴백한다.
    if (apiSession) {
      startSession(sessionId, buildLogsFromApiSession(apiSession, exerciseMap), true, apiSession.title);
      return;
    }
    if (sessionFetchFailed) {
      const logs = fallbackTemplate
        ? buildLogsFromApiTemplate(fallbackTemplate, exerciseMap)
        : FALLBACK_LOGS;
      startSession(sessionId, logs, false);
    }
    // apiSession/sessionFetchFailed 둘 다 아직이면(조회 중) 대기 — 다음 렌더에서 재평가됨.
  }, [storeHydrated, sessionId, apiSession, sessionFetchFailed, fallbackTemplate, exerciseMap, startSession]);

  // 운동 중 종목을 추가하면(exercise-picker → addItems) 서버 세션엔 새 log가 생기지만,
  // 화면은 로컬 store를 그려서 보고 있어서 자동으로 안 보인다. apiSession이 갱신될 때마다
  // 로컬에 없는 log만 골라 이어붙인다 — 이미 있는 log(진행 중인 타이머 등)는 건드리지 않는다.
  useEffect(() => {
    if (!isRealSession || !apiSession || sessionId !== storedSessionId) return;
    const existingIds = new Set(logs.map((log) => log.id));
    const newApiLogs = apiSession.logs.filter((log) => !existingIds.has(log.id));
    if (newApiLogs.length === 0) return;
    appendLogs(buildLogsFromApiSession({ ...apiSession, logs: newApiLogs }, exerciseMap));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiSession, isRealSession, sessionId, storedSessionId, exerciseMap]);

  const allCompleted = logs.length > 0 && logs.every((log) => log.completed);
  const [toast, setToast] = useState<AppToastData | null>(null);
  const toastIdRef = useRef(0);
  const showToast = (message: string, actionLabel: string, onAction: () => void) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message, actionLabel, onAction });
  };
  // allCompleted가 false -> true로 바뀔 때 "운동 종료" 버튼을 한 번 강조한다(transform만 사용, 레이아웃 불변).
  const finishPulse = useRef(new Animated.Value(1)).current;
  const prevAllCompletedRef = useRef(allCompleted);
  useEffect(() => {
    const was = prevAllCompletedRef.current;
    prevAllCompletedRef.current = allCompleted;
    if (!allCompleted || was) return;
    Animated.sequence([
      Animated.timing(finishPulse, { toValue: 1.06, duration: 220, useNativeDriver: true }),
      Animated.timing(finishPulse, { toValue: 1, duration: 380, useNativeDriver: true }),
    ]).start();
    return () => finishPulse.stopAnimation();
  }, [allCompleted]);
  // 컨테이너 높이와 종료 버튼 top(같은 컨테이너 기준) — 토스트 bottom 오프셋 계산용.
  const [containerHeight, setContainerHeight] = useState<number | null>(null);
  const [finishTop, setFinishTop] = useState<number | null>(null);
  const [showDifficultyModal, setShowDifficultyModal] = useState(false);
  const [selectedDifficulty, setSelectedDifficulty] = useState<number | null>(null);

  const handleClose = () => {
    router.dismissTo("/home");
  };

  // 로그 하나의 기록 여부 — 종목 정보로 유산소/맨몸을 판별한다.
  const logHasRecord = (log: ExerciseLog) =>
    hasLogRecord(log, isCardioExercise(exerciseMap.get(log.exerciseId)));

  // 종료 직전, 완료 체크 안 한 로그 중 기록이 있는 것을 서버에 저장한다(completed는 보내지 않음).
  // 서버가 부분 수행(경험치 50)을 판정하려면 미완료 종목의 기록도 서버에 있어야 한다.
  // 실패해도 종료는 막지 않는다(오류 로깅은 인터셉터가 처리).
  // settledLogs: 흐르던 타이머를 정산한 직후의 로그(렌더 시점 logs는 정산 전 값이라 쓰지 않는다).
  const flushIncompleteLogs = async (settledLogs: ExerciseLog[]) => {
    const targets = settledLogs.filter((log) => !log.completed && logHasRecord(log));
    const results = await Promise.allSettled(
      targets.map((log) => {
        const exercise = exerciseMap.get(log.exerciseId);
        return patchSessionLog.mutateAsync({
          sessionId,
          logId: log.id,
          ...buildLogPayload(log, isCardioExercise(exercise), isBodyweightExercise(exercise), true),
        });
      })
    );
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        console.warn("미완료 기록 저장 실패(종료는 계속 진행)", targets[index].id);
      }
    });
  };

  // 기록이 하나도 없는 채 종료 — COMPLETED를 보내지 않고 세션을 정리한다.
  // 예약 출신이고 날짜가 오늘/미래면 SCHEDULED로 되돌려 예약을 유지(로그 보존),
  // 즉흥 시작이거나 날짜가 지난 예약이면 삭제(하드 삭제)한다. 실패해도 종료 흐름은 막지 않는다.
  const discardEmptySession = async (settledLogs: ExerciseLog[]) => {
    // 메모리 값이 없으면(앱 재시작 등) 영속 저장된 값으로 복구한다. 둘 다 없으면 즉흥 시작으로
    // 간주해 DELETE — 예약이 아닌 세션을 SCHEDULED로 되돌리면 없던 예정 운동이 생기기 때문이다.
    const originId = scheduledOriginSessionId ?? (await loadScheduledOrigin());
    const fromSchedule = originId === sessionId;
    // 날짜 비교의 "오늘"은 한국(KST) 기준. 날짜를 못 읽었으면(드문 경우) 예약을 잃는 쪽이 더 나쁘므로 유지한다.
    const keepSchedule = fromSchedule && (!apiSession?.date || apiSession.date >= getTodayKstISODate());
    try {
      if (keepSchedule) {
        // 체크만 하고 기록이 0인 완료 로그는 먼저 해제 — 되돌린 예약을 다시 열 때 완료로 보이지 않게.
        // 해제 실패가 되돌리기를 막지는 않는다. date는 보내지 않는다(바뀌면 안 됨).
        const checked = settledLogs.filter((log) => log.completed);
        await Promise.allSettled(
          checked.map((log) =>
            patchSessionLog.mutateAsync({ sessionId, logId: log.id, completed: false })
          )
        );
        await patchSession.mutateAsync({ sessionId, status: "SCHEDULED" });
      } else {
        // 상세 조회부터 끄고(404 방지) 캐시를 제거한 뒤 삭제한다. 목록 무효화는 훅이 처리한다.
        setSessionGone(true);
        queryClient.removeQueries({ queryKey: ["sessions", sessionId] });
        try {
          await deleteSession.mutateAsync(sessionId);
        } catch (error) {
          // 404는 이미 지워진 것이므로 성공으로 본다.
          if (!(isAxiosError(error) && error.response?.status === 404)) throw error;
        }
      }
    } catch {
      // 서버에 진행 중 세션이 남을 수 있다. 사용자는 요약 화면으로 계속 보낸다.
      console.warn("빈 운동 세션 정리 실패(종료는 계속 진행)", sessionId);
      appAlert("운동 기록을 정리하지 못했어요.");
    }
  };

  // 세트 리마인드 알림 취소 — 알림 id는 스토어에 있어서 화면을 닫았다 열어도 취소할 수 있다.
  // 정산/세트 완료가 스토어의 id를 비우기 전에 호출해야 한다. 실패해도 흐름은 막지 않는다.
  const cancelSetReminders = (targetLogs: ExerciseLog[]) => {
    targetLogs.forEach((log) => {
      if (log.setStartedAt && log.setReminderId) cancelSetTimerReminder(log.setReminderId).catch(() => {});
    });
  };

  // "세트 시작" — 스토어에 시작 시각을 올리고 리마인드 알림을 예약해 id를 스토어에 저장한다.
  // 권한 거부 등으로 id가 null이거나 예약이 실패하면 알림 없이 조용히 진행한다.
  const handleStartSet = (logId: string) => {
    hapticSetStart();
    startSet(logId);
    scheduleSetTimerReminder()
      .then((id) => {
        if (!id) return;
        // 예약이 끝나기 전에 세트가 이미 끝났다면 저장하지 않고 바로 취소한다.
        if (!setSetReminderId(logId, id)) cancelSetTimerReminder(id).catch(() => {});
      })
      .catch(() => {});
  };

  // "세트 완료" — 기록을 붙이기 전에 스토어의 알림 id로 취소한다(기록이 id를 비운다).
  const handleRecordSetTiming = (logId: string, timing: SetTiming) => {
    hapticSetComplete();
    cancelSetReminders(useWorkoutSessionStore.getState().logs.filter((log) => log.id === logId));
    recordSetTiming(logId, timing);
  };

  const handleFinish = async (perceivedDifficulty?: number) => {
    // 서버 전송·요약 화면 이동 전에 흐르던 타이머(유산소 구간/진행 중 세트)를 먼저 정산한다.
    cancelSetReminders(useWorkoutSessionStore.getState().logs);
    settleAllTimers();
    const settledLogs = useWorkoutSessionStore.getState().logs;
    if (isRealSession && !settledLogs.some(logHasRecord)) {
      await discardEmptySession(settledLogs);
    } else if (isRealSession) {
      // 모든 flush PATCH가 끝난 뒤에 status PATCH를 보낸다.
      await flushIncompleteLogs(settledLogs);
      try {
        const completed = await patchSession.mutateAsync({ sessionId, status: "COMPLETED", perceivedDifficulty });
        setXpResult(completed.xp ?? null);
      } catch {
        appAlert("운동 종료 처리에 실패했어요. 다시 시도해주세요.");
        return;
      }
    }
    // 서버 완료/정리가 끝났으니 운동은 끝난 것 — 요약 화면이 남아 있어도 Live Activity는 지금 꺼야 한다.
    useWorkoutSessionStore.getState().markFinished();
    hapticWorkoutFinish();
    // 세트 완료 없이 다른 운동으로 넘어간 것들 때문에 남아있을 수 있는 리마인드 알림을
    // 정리한다 — 운동을 종료했다는 건 더 이상 어떤 세트도 진행 중이 아니라는 뜻이라,
    // 실패해도 종료 자체를 막을 이유는 없어서 별도로 감싸 무시한다.
    cancelAllSetTimerReminders().catch(() => {});
    setToast(null);
    router.push("/workout/summary");
  };

  const handleConfirmDifficulty = () => {
    setShowDifficultyModal(false);
    handleFinish(selectedDifficulty ?? undefined);
  };

  const handleFinishPress = async () => {
    // 목표 세트를 다 채운 종목은 "종목 완료로 표시"를 누르지 않았어도 완료로 본다 — 다 해냈는데
    // "완료하지 않은 운동이 있어요"라고 되묻는 것이 이상하다. 진행 중인 세트·측정이 있는 종목은 건드리지 않는다.
    const reached = useWorkoutSessionStore
      .getState()
      .logs.filter(
        (log) =>
          !log.completed &&
          !log.setStartedAt &&
          !log.durationStartedAt &&
          isLogTargetReached(log, isCardioExercise(exerciseMap.get(log.exerciseId)))
      );
    for (const log of reached) {
      if (!(await doComplete(log))) return;
    }
    const latest = useWorkoutSessionStore.getState().logs;
    if (latest.length > 0 && latest.every((log) => log.completed)) {
      setShowDifficultyModal(true);
      return;
    }
    appAlert("완료하지 않은 운동이 있어요", "그래도 운동을 종료할까요?", [
      { text: "계속 할게요", style: "cancel" },
      {
        text: "종료",
        style: "destructive",
        // 기록이 하나도 없으면 운동강도 모달 없이 바로 종료(모달의 "건너뛰기"와 같은 경로).
        // 흐르는 중인 타이머 시간도 기록으로 친다 — 실제 정산은 handleFinish에서 한다.
        onPress: () => {
          const nowMs = Date.now();
          const latestLogs = useWorkoutSessionStore.getState().logs;
          if (latestLogs.some((log) => logHasRecord(settleRunningTimers(log, nowMs)))) setShowDifficultyModal(true);
          else handleFinish();
        },
      },
    ]);
  };


  // 실제 완료 처리 — 서버 PATCH(실제 세션) 성공 후 로컬 완료. 성공 여부를 돌려준다.
  const doComplete = async (log: ExerciseLog): Promise<boolean> => {
    if (isRealSession) {
      const isCardio = isCardioExercise(exerciseMap.get(log.exerciseId));
      const isBodyweight = isBodyweightExercise(exerciseMap.get(log.exerciseId));
      try {
        await patchSessionLog.mutateAsync({
          sessionId,
          logId: log.id,
          completed: true,
          ...buildLogPayload(log, isCardio, isBodyweight),
        });
      } catch {
        appAlert("기록 저장에 실패했어요. 다시 시도해주세요.");
        return false;
      }
    }
    completeLog(log.id);
    return true;
  };

  // "완료로 표시" — 항상 즉시 완료한다(확인 알럿 없음). 미달 완료일 때만 "되돌리기" 토스트로 안내한다.
  const handleCompleteLog = async (log: ExerciseLog) => {
    // 흐르던 타이머를 먼저 정산해 그 시간까지 서버에 보낸다 — 완료 후 이 운동의 타이머는 멈춘 상태가 된다.
    cancelSetReminders(useWorkoutSessionStore.getState().logs.filter((item) => item.id === log.id));
    settleLogTimers(log.id);
    const settledLog = useWorkoutSessionStore.getState().logs.find((item) => item.id === log.id) ?? log;
    const isCardio = isCardioExercise(exerciseMap.get(log.exerciseId));
    const reached = isLogTargetReached(settledLog, isCardio);
    const ok = await doComplete(settledLog);
    if (!ok) return;
    if (!reached) {
      showToast("완료로 표시했어요", "되돌리기", () => {
        setToast(null);
        void handleResumeLog(log);
      });
      return;
    }
    // 목표를 채우고 모두 완료된 경우는 토스트 없이 "운동 종료" 버튼 강조(allCompleted 효과)로 안내한다.
  };

  // 완료 취소(이어서 하기) — 실제 세션이면 서버에 completed:false만 보내 되돌리고(기록 필드는
  // 보내지 않아 서버 값 유지), 실패하면 로컬은 그대로 둔다.
  const handleResumeLog = async (log: ExerciseLog) => {
    if (isRealSession) {
      try {
        await patchSessionLog.mutateAsync({ sessionId, logId: log.id, completed: false });
      } catch (error) {
        appAlert(getKoreanApiErrorMessage(error) ?? "완료 취소에 실패했어요. 다시 시도해주세요.");
        return;
      }
    }
    uncompleteLog(log.id);
  };

  // 운동 중에도 목표 세트 수를 조정할 수 있게 — PATCH updateItems로 서버에 반영하고
  // 성공하면 로컬에도 같은 값을 반영한다(완료된/진행 중인 세트 기록은 유지됨).
  const handleAdjustTargetSets = async (log: ExerciseLog, delta: number) => {
    const nextTargetSets = Math.max(1, log.targetSets + delta);
    if (nextTargetSets === log.targetSets) return;
    if (isRealSession) {
      try {
        await patchSession.mutateAsync({
          sessionId,
          updateItems: [
            {
              logId: log.id,
              exerciseId: log.exerciseId,
              sortOrder: log.sortOrder,
              targetSets: nextTargetSets,
              targetReps: log.targetReps,
              targetWeight: log.targetWeight,
            },
          ],
        });
      } catch {
        appAlert("목표 세트 수 변경에 실패했어요. 다시 시도해주세요.");
        return;
      }
    }
    setTargetSets(log.id, nextTargetSets);
  };

  if (sessionId !== storedSessionId) {
    return null;
  }

  const activeLog = logs.find((log) => log.id === expandedId) ?? logs.find((log) => !log.completed) ?? logs[0];
  // 목록 표시 순서만 진행중 > 대기 > 완료로 정렬 — 완료된 운동은 맨 아래로 밀려난다.
  // (정렬은 sort()가 안정 정렬이라 같은 우선순위 안에서는 원래 순서 유지)
  const sortedLogs = [...logs].sort((a, b) => logListPriority(a) - logListPriority(b));
  const anyTimerRunning = logs.some((log) => log.setStartedAt != null || log.durationStartedAt != null);

  return (
    // 이 화면은 presentation:"modal"로 뜨는 네이티브 모달 화면이다. app/_layout.tsx에 한 번만
    // 마운트된 전역 AppAlertModal은 Stack의 형제로 렌더되는데, 이 화면처럼 네이티브 모달로
    // 띄운 화면 위에서는 그 오버레이가 화면 뒤로 깔려 버튼이 안 눌리는 문제가 있었다
    // (완료 저장 실패 alert가 이 화면 뒤에 깔리는 버그로 발견) — 이 화면 안에도 하나 더
    // 마운트해서 같은 네이티브 레이어(이 화면 자신) 위에서 뜨게 한다.
    <>
      <KeyboardDismissView>
      <SafeAreaView
        style={styles.container}
        onLayout={(e) => setContainerHeight(e.nativeEvent.layout.height)}
      >
      <View style={styles.header}>
        <AppText style={styles.headerTitle} numberOfLines={1}>
          {apiSession?.title ?? fallbackTemplate?.name ?? "운동 진행 중"}
        </AppText>
        <PressableScale accessibilityRole="button" onPress={handleClose} hitSlop={16}>
          <AppText style={styles.closeButtonText}>닫기</AppText>
        </PressableScale>
      </View>

      {/* 위쪽 패널은 고정하고 운동 목록만 스크롤한다. 작은 화면이나 큰 글자 설정에서 패널이 다 안 들어가면
          패널도 그 안에서 스크롤돼 "운동 종료"가 밀려나지 않는다. */}
      <ScrollView
        style={styles.panelScroll}
        contentContainerStyle={styles.panelContent}
        alwaysBounceVertical={false}
        automaticallyAdjustKeyboardInsets
        {...keyboardScrollProps}
      >
      {activeLog && (
        <ActiveExercisePanel
          key={activeLog.id}
          log={activeLog}
          position={logs.findIndex((log) => log.id === activeLog.id) + 1}
          total={logs.length}
          isCardio={isCardioExercise(exerciseMap.get(activeLog.exerciseId))}
          isBodyweight={isBodyweightExercise(exerciseMap.get(activeLog.exerciseId))}
          onChangeField={(field, value) => updateField(activeLog.id, field, value)}
          onAdjustSets={(delta) => adjustActualSets(activeLog.id, delta)}
          onAdjustTargetSets={(delta) => handleAdjustTargetSets(activeLog, delta)}
          onRecordSetTiming={(timing) => handleRecordSetTiming(activeLog.id, timing)}
          onStartSet={() => handleStartSet(activeLog.id)}
          onStartDuration={() => startDuration(activeLog.id)}
          onStopDuration={() => stopDuration(activeLog.id)}
          onComplete={() => handleCompleteLog(activeLog)}
          onResume={() => handleResumeLog(activeLog)}
        />
      )}
      </ScrollView>

      <View style={styles.listSection}>
        <View style={styles.listHeaderRow}>
          <AppText style={styles.sectionTitle}>운동 목록</AppText>
          {isRealSession && (
            <PressableScale
              accessibilityRole="button"
              style={styles.addExerciseButton}
              onPress={handleAddExercisePress}
              hitSlop={10}
            >
              <Plus size={16} color={colors.text2} />
              <AppText style={styles.addExerciseButtonText}>운동 추가</AppText>
            </PressableScale>
          )}
        </View>
        <ScrollView style={styles.list} contentContainerStyle={styles.listContent} {...keyboardScrollProps}>
        {sortedLogs.map((log) => {
          const active = log.id === activeLog?.id;
          const isCardio = isCardioExercise(exerciseMap.get(log.exerciseId));
          const statusText = isCardio
            ? log.completed
              ? `${formatSeconds(Number(log.actualDurationSeconds) || 0)} 완료`
              : Number(log.targetDurationSeconds) > 0
                ? formatSeconds(log.targetDurationSeconds)
                : "" // 목표 시간이 없으면 표기 생략
            : log.completed
              ? `${log.actualSets || 0}세트 완료`
              : `${log.actualSets || 0}/${log.targetSets} 세트`;
          return (
            <PressableScale
              key={log.id}
              style={styles.listItem}
              onPress={() => setExpandedId(log.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${log.name} ${statusText}`}
            >
              <AppText style={[styles.listItemName, active && styles.listItemNameActive]} numberOfLines={1}>
                {log.name}
              </AppText>
              <AppText style={styles.listItemStatus}>{statusText}</AppText>
            </PressableScale>
          );
        })}
        </ScrollView>
      </View>

      {/* 모든 운동이 완료되기 전엔 톤 다운(색만 바꾸고 크기/위치는 고정) — 눌러서 일찍 종료하는 건 계속 가능 */}
      <Animated.View
        style={{ transform: [{ scale: finishPulse }] }}
        onLayout={(e) => setFinishTop(e.nativeEvent.layout.y)}
      >
        {/* 민트 주 버튼은 화면에 하나만 — 세트/측정이 진행 중이면 그쪽 버튼이 주 버튼이라 여기는 조용하게 둔다. */}
        {allCompleted && !anyTimerRunning ? (
          <PrimaryButton title="운동 종료" onPress={handleFinishPress} style={styles.finishButton} />
        ) : (
          <QuietButton title="운동 종료" onPress={handleFinishPress} style={styles.finishButton} />
        )}
      </Animated.View>

      {/* 토스트는 측정된 "운동 종료" 버튼 top 바로 위(간격 16)에 둔다. 같은 컨테이너 좌표계라 safe area가 자동 반영된다.
          측정 전에는 그리지 않는다(레이아웃 직후 한 프레임 안에 측정됨). */}
      {finishTop !== null && containerHeight !== null && (
        <AppToast
          toast={toast}
          onDismiss={() => setToast(null)}
          bottom={containerHeight - finishTop + TOAST_GAP}
        />
      )}

      <Modal
        visible={showDifficultyModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowDifficultyModal(false)}
      >
        <View style={styles.difficultyOverlay}>
          <View style={styles.difficultyCard}>
            <Text style={styles.difficultyTitle}>오늘 운동 강도가 어땠나요?</Text>
            <Text style={styles.difficultySubtitle}>1(아주 쉬움) ~ 10(최대 강도)</Text>
            <View style={styles.difficultyGrid}>
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                <Pressable
                  key={n}
                  style={[styles.difficultyChip, selectedDifficulty === n && styles.difficultyChipActive]}
                  onPress={() => setSelectedDifficulty(n)}
                >
                  <Text
                    style={[
                      styles.difficultyChipText,
                      selectedDifficulty === n && styles.difficultyChipTextActive,
                    ]}
                  >
                    {n}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              style={[styles.difficultyConfirmButton, !selectedDifficulty && styles.difficultyConfirmButtonDisabled]}
              onPress={handleConfirmDifficulty}
              disabled={!selectedDifficulty}
            >
              <Text style={styles.difficultyConfirmButtonText}>완료</Text>
            </Pressable>
            <Pressable onPress={() => { setShowDifficultyModal(false); handleFinish(); }}>
              <Text style={styles.difficultySkipText}>건너뛰기</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      </SafeAreaView>
      </KeyboardDismissView>
      <AppAlertModal />
    </>
  );
}

type ActiveExercisePanelProps = {
  log: ExerciseLog;
  // "2 / 5 종목" 표시용 — 루틴에 적힌 순서 기준 위치(1부터)와 전체 종목 수.
  position: number;
  total: number;
  isCardio: boolean;
  isBodyweight: boolean;
  onChangeField: (field: ActualField, value: string) => void;
  onAdjustSets: (delta: number) => void;
  onAdjustTargetSets: (delta: number) => void;
  onRecordSetTiming: (timing: SetTiming) => void;
  onStartSet: () => void;
  onStartDuration: () => void;
  onStopDuration: () => void;
  onComplete: () => void;
  onResume: () => void;
};

// 화면 상단에 고정된, 지금 진행 중인 운동 하나만 보여주는 패널.
// 목록의 다른 운동을 탭하면 이 패널의 대상이 바뀐다(각 운동마다 개별 타이머를 두지 않음).
// 크기 순서는 "몇 세트째인가"가 가장 크고, 그다음이 지금 누를 버튼이다 — 운동 중에는 화면을 1~2초만 본다.
function ActiveExercisePanel({
  log,
  position,
  total,
  isCardio,
  isBodyweight,
  onChangeField,
  onAdjustSets,
  onAdjustTargetSets,
  onRecordSetTiming,
  onStartSet,
  onStartDuration,
  onStopDuration,
  onComplete,
  onResume,
}: ActiveExercisePanelProps) {
  // 이 종목의 목표를 다 채웠으면 "종목 완료로 표시"를 또렷하게 보여준다(그 전에도 누를 수는 있다 — 일찍 끝낼 수 있어야 함).
  const targetReached = isLogTargetReached(log, isCardio);
  // 글자 링크가 아니라 버튼으로 둔다. 목표를 다 채우면 지금 눌러야 할 "끝내는 동작"이라 민트 채움이고,
  // 그 전에는 어두운 보조 버튼이다(일찍 끝낼 수 있어야 한다). 세트가 진행 중이면 그 "세트 완료"가 민트라서
  // 민트가 두 개 되지 않게 이 버튼은 조용하게 둔다.
  const completeButton =
    targetReached && !log.setStartedAt ? (
      <PrimaryButton title="종목 완료로 표시" size="sm" onPress={onComplete} style={styles.completeButton} />
    ) : (
      <QuietButton title="종목 완료로 표시" size="sm" onPress={onComplete} style={styles.completeButton} />
    );

  return (
    <View style={styles.activePanel}>
      <View style={styles.activeNameRow}>
        <AppText style={styles.activeName} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
          {log.name}
        </AppText>
        <AppText style={styles.activePosition}>
          {position} / {total} 종목
        </AppText>
      </View>

      {log.completed ? (
        <>
          <View style={styles.doneWrap}>
            <CircleCheck size={20} color={colors.text} />
            <AppText style={styles.doneText}>
              {isCardio
                ? `완료된 운동이에요 · ${formatSeconds(Number(log.actualDurationSeconds) || 0)}`
                : `완료된 운동이에요 · ${log.actualSets || 0}세트`}
            </AppText>
          </View>
          {!isCardio && log.setTimings.length > 0 && (
            <SetTimingHistory setTimings={log.setTimings} setRecords={log.setRecords} isBodyweight={isBodyweight} />
          )}
          <QuietButton title="이어서 하기" onPress={onResume} />
        </>
      ) : isCardio ? (
        <>
          <DurationTimer
            targetDurationSeconds={log.targetDurationSeconds}
            actualDurationSeconds={Number(log.actualDurationSeconds) || 0}
            startedAt={log.durationStartedAt}
            onStart={onStartDuration}
            onStop={onStopDuration}
          />
          <View style={styles.cardioCompleteRow}>{completeButton}</View>
        </>
      ) : (
        <>
          <SetTimer
            setTimings={log.setTimings}
            completedSets={completedSetCount(log.setTimings.length, log.actualSets)}
            targetSets={log.targetSets}
            targetReached={targetReached}
            startedAt={log.setStartedAt}
            onStart={onStartSet}
            onRecordSetTiming={onRecordSetTiming}
          >
            <View style={styles.stepperRow}>
              {!isBodyweight && (
                <NumberStepper
                  label="무게"
                  unit="kg"
                  value={log.actualWeight}
                  onStep={(direction) => onChangeField("actualWeight", stepWeight(log.actualWeight, direction))}
                  onChangeText={(value) => onChangeField("actualWeight", sanitizeWeightInput(value))}
                />
              )}
              <NumberStepper
                label="반복"
                unit="회"
                value={log.actualReps}
                onStep={(direction) => onChangeField("actualReps", stepReps(log.actualReps, direction))}
                onChangeText={(value) => onChangeField("actualReps", value)}
              />
            </View>
          </SetTimer>

          <View style={styles.inlineStepperRow}>
            <InlineStepper label="목표 세트" value={log.targetSets} onStep={onAdjustTargetSets} />
            <InlineStepper label="완료한 세트" value={Number(log.actualSets) || 0} onStep={onAdjustSets} />
          </View>
          {/* 버튼은 오른쪽 위에 고정한다 — 세트가 쌓여 왼쪽 기록이 길어져도 버튼 위치는 그대로다. */}
          <View style={styles.historyRow}>
            <SetTimingHistory
              setTimings={log.setTimings}
              setRecords={log.setRecords}
              isBodyweight={isBodyweight}
              reserveRows={log.targetSets}
            />
            {completeButton}
          </View>
        </>
      )}
    </View>
  );
}

// 자주 바꾸지 않는 값(목표 세트 수, 완료한 세트 수)용 작은 − 값 +. 버튼 하나가 44pt 높이를 갖는다.
function InlineStepper({ label, value, onStep }: { label: string; value: number; onStep: (delta: number) => void }) {
  return (
    <View style={styles.inlineStepper}>
      <AppText style={styles.inlineStepperLabel} numberOfLines={1}>
        {label}
      </AppText>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${label} 줄이기`}
        onPress={() => onStep(-1)}
        style={styles.inlineStepperButton}
      >
        <Minus size={16} color={colors.text2} />
      </PressableScale>
      <AppText style={styles.inlineStepperValue}>{value}</AppText>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${label} 늘리기`}
        onPress={() => onStep(1)}
        style={styles.inlineStepperButton}
      >
        <Plus size={16} color={colors.text} />
      </PressableScale>
    </View>
  );
}

type SetTimerProps = {
  setTimings: SetTiming[];
  // 화면에 보여줄 완료 세트 수 — 타이머 기록과 수동 조절 중 큰 값(lib/session/setProgress).
  completedSets: number;
  targetSets: number;
  // 목표 세트를 다 채웠는지 — 그러면 민트는 "종목 완료로 표시"에 모으고 세트 시작 버튼은 조용하게 둔다.
  targetReached?: boolean;
  // 진행 중 세트의 시작 시각(스토어 값) — null이 아니면 세트가 진행 중이다.
  startedAt: string | null;
  onStart: () => void;
  onRecordSetTiming: (timing: SetTiming) => void;
  // 세트 칸과 주 버튼 사이에 들어갈 내용(무게·반복 조절).
  children?: ReactNode;
};

// 타이머가 흐르는 동안 화면 갱신용으로 1초마다 현재 시각을 돌려준다.
// 시간 계산 자체는 스토어의 시작 시각 기준이라, 백그라운드에서 tick이 밀리거나 화면을 닫았다
// 열어도 값이 어긋나지 않는다. 앱이 다시 활성화되면 다음 tick을 기다리지 않고 바로 갱신한다.
function useNowTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setNow(Date.now());
    });
    // 언마운트/정지 시엔 tick만 정리한다 — 스토어의 시작 시각은 건드리지 않는다.
    return () => {
      clearInterval(interval);
      subscription.remove();
    };
  }, [active]);
  return now;
}

// 세트 칸이 이보다 많으면 칸을 그리지 않는다 — 너무 잘게 쪼개져 읽히지 않고, 숫자가 이미 위에 크게 있다.
const MAX_SET_SEGMENTS = 8;

// 세트 진행 칸. 완료는 흰색, 진행 중은 민트(조금 넓게), 남은 것은 어두운 회색.
// 민트는 "지금 진행 중"인 칸 하나에만 쓴다(잠금화면 Live Activity와 같은 규칙).
function SetSegments({ completed, targetSets, running }: { completed: number; targetSets: number; running: boolean }) {
  const count = Math.max(targetSets, completed + (running ? 1 : 0));
  // 칸을 그리지 않을 때도 같은 높이를 잡아, 세트 수가 바뀌어도 아래 버튼이 움직이지 않게 한다.
  if (count < 1 || count > MAX_SET_SEGMENTS) return <View style={styles.segments} />;
  return (
    <View style={styles.segments}>
      {Array.from({ length: count }, (_, index) => {
        const isDone = index < completed;
        const isCurrent = running && index === completed;
        return (
          <View
            key={index}
            style={[
              styles.segment,
              isDone && styles.segmentDone,
              isCurrent && styles.segmentCurrent,
            ]}
          />
        );
      })}
    </View>
  );
}

// 세트별 스톱워치. pause 없음 — "N세트 시작" → "N세트 완료" 한 번씩만 눌러
// 세트 하나의 시작/종료 시각을 기록한다(휴식시간은 추적하지 않음).
// 목표 세트 수를 넘겨도 계속 기록할 수 있게 두되(추가 세트를 실제로 더 하는 경우 대비),
// 목표 초과 여부만 라벨로 구분해서 보여준다.
function SetTimer({
  setTimings,
  completedSets,
  targetSets,
  targetReached = false,
  startedAt,
  onStart,
  onRecordSetTiming,
  children,
}: SetTimerProps) {
  const running = startedAt != null;
  const now = useNowTick(running);
  const elapsedSeconds = runningElapsedSeconds(startedAt, now);
  // "세트 완료"를 깜빡하고 폰을 놓아버린 경우를 잡기 위한 리마인드 알림은 스토어(setReminderId)에
  // 있고 예약/취소는 화면 핸들러가 맡는다. 다른 운동으로 전환/화면 이탈(unmount)해도 일부러
  // 취소하지 않는다 — 그게 "깜빡했을" 상황이라 알림이 울려야 의미가 있다. 다만 돌아와서
  // "세트 완료"/완료로 표시를 하면 스토어의 id로 취소된다.
  // 기록에 남기는 순번은 타이머 기록 수 그대로 두고(스토어·서버와 같은 기준),
  // 화면의 세트 번호만 완료 세트 수를 따른다 — 손으로 세트 수를 올렸을 때 큰 숫자가 어긋나지 않게.
  const currentSetIndex = setTimings.length;
  const setNumber = completedSets + 1;
  const isOverTarget = targetSets > 0 && setNumber > targetSets;

  const handleStop = () => {
    if (startedAt) {
      // 스토어의 recordSetTiming이 기록을 붙이면서 진행 중 세트 시작 시각도 함께 비운다.
      onRecordSetTiming({
        setIndex: currentSetIndex,
        startedAt,
        endedAt: new Date().toISOString(),
      });
    }
  };

  return (
    <View style={styles.timerBlock}>
      <View style={styles.heroRow}>
        <BigNumber
          size="hero"
          value={setNumber}
          unit={`/ ${targetSets} 세트${isOverTarget ? " · 초과" : ""}`}
          style={styles.heroNumber}
        />
        {/* 흐르는 동안만 민트 — 멈춰 있을 때는 회색 0:00으로 "쉬는 중"임을 색으로 알린다. */}
        <AppText style={[styles.clock, running && styles.clockRunning]}>{formatSeconds(elapsedSeconds)}</AppText>
      </View>
      <SetSegments completed={completedSets} targetSets={targetSets} running={running} />
      {children}
      {/* 민트로 채운 버튼은 세트가 진행 중일 때만 — 색 덩어리만 봐도 시작 전인지 진행 중인지 구분된다. */}
      {running ? (
        <PrimaryButton size="lg" title={`${setNumber}세트 완료`} onPress={handleStop} />
      ) : (
        // 목표를 다 채운 뒤의 추가 세트는 조용한 버튼 — 민트 테두리까지 있으면 "종목 완료로 표시"의 민트와 시선이 갈린다.
        <QuietButton
          size="lg"
          variant={targetReached ? "filled" : "outline"}
          title={`${setNumber}세트 시작`}
          onPress={onStart}
        />
      )}
    </View>
  );
}

function formatSeconds(total: number): string {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

type DurationTimerProps = {
  targetDurationSeconds: number;
  // 멈춘 구간까지의 누적 시간(스토어 값).
  actualDurationSeconds: number;
  // 지금 흐르는 구간의 시작 시각(스토어 값) — null이 아니면 측정 중이다.
  startedAt: string | null;
  onStart: () => void;
  onStop: () => void;
};

// 유산소용 단일 누적 스톱워치 — 세트 개념이 없어서 시작/정지를 여러 번 오갈 수 있다(일시정지 후 이어서 측정 가능).
// 시작 시각과 누적 시간은 스토어에 있어서, 화면을 닫았다 열어도 흐르던 시간이 이어진다.
// 세트 번호 자리에 경과 시간을 가장 크게 보여준다.
function DurationTimer({ targetDurationSeconds, actualDurationSeconds, startedAt, onStart, onStop }: DurationTimerProps) {
  const running = startedAt != null;
  const now = useNowTick(running);
  // 표시 시간 = 누적 시간 + 흐르는 구간 — 정지하면 스토어가 같은 계산으로 누적 시간에 합친다.
  const elapsedSeconds = actualDurationSeconds + runningElapsedSeconds(startedAt, now);

  return (
    <View style={styles.timerBlock}>
      <BigNumber
        size="hero"
        value={formatSeconds(elapsedSeconds)}
        unit={targetDurationSeconds > 0 ? `/ 목표 ${formatSeconds(targetDurationSeconds)}` : undefined}
      />
      {running ? (
        <PrimaryButton size="lg" title="일시정지" onPress={onStop} />
      ) : (
        <QuietButton
          size="lg"
          variant="outline"
          title={elapsedSeconds > 0 ? "이어서 측정" : "측정 시작"}
          onPress={onStart}
        />
      )}
    </View>
  );
}

// 세트마다 한 줄: "1세트 · 25kg × 12회 · 00:09". 세트별 무게·반복은 이 기능 이후에 끝낸 세트에만 있어서
// 없으면 시간만 보여준다. 목표 세트 수만큼 자리를 미리 잡아, 세트가 쌓여도 아래 목록이 밀리지 않게 한다.
const SET_HISTORY_ROW_HEIGHT = 22;
const SET_HISTORY_MAX_RESERVED_ROWS = 6;

function SetTimingHistory({
  setTimings,
  setRecords,
  isBodyweight,
  reserveRows = 0,
}: {
  setTimings: SetTiming[];
  setRecords?: SetRecord[];
  isBodyweight: boolean;
  reserveRows?: number;
}) {
  const reserved = Math.min(Math.max(reserveRows, 0), SET_HISTORY_MAX_RESERVED_ROWS) * SET_HISTORY_ROW_HEIGHT;
  return (
    <View style={[styles.timerHistory, { minHeight: reserved }]}>
      {setTimings.map((timing, index) => {
        const seconds = Math.round(
          (new Date(timing.endedAt).getTime() - new Date(timing.startedAt).getTime()) / 1000
        );
        const record = setRecords?.[index];
        const amount = record
          ? isBodyweight || record.weight <= 0
            ? `${record.reps}회`
            : `${record.weight}kg × ${record.reps}회`
          : null;
        return (
          <AppText key={timing.setIndex} style={styles.timerHistoryText}>
            {timing.setIndex + 1}세트 · {amount ? `${amount} · ` : ""}
            {formatSeconds(Math.max(0, seconds))}
          </AppText>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: SCREEN_HORIZONTAL_MARGIN,
    paddingTop: space.s16,
    gap: space.s12,
  },
  headerTitle: {
    ...type.label,
    color: colors.text2,
    flexShrink: 1,
  },
  closeButtonText: {
    ...type.label,
    color: colors.text2,
  },
  activePanel: {
    gap: space.s12,
    marginBottom: space.s20,
  },
  activeNameRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space.s12,
  },
  activeName: {
    ...type.heading,
    color: colors.text,
    flexShrink: 1,
  },
  activePosition: {
    ...type.meta,
    color: colors.text3,
  },
  doneWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.s8,
    paddingVertical: space.s8,
  },
  doneText: {
    ...type.body,
    color: colors.text,
    flexShrink: 1,
  },
  timerBlock: {
    gap: space.s12,
  },
  heroRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: space.s12,
  },
  heroNumber: {
    flex: 1,
  },
  clock: {
    color: colors.text3,
    fontSize: 24,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    paddingBottom: space.s8,
  },
  clockRunning: {
    color: colors.accent,
  },
  segments: {
    flexDirection: "row",
    gap: 5,
    height: 5,
  },
  segment: {
    flex: 1,
    height: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.track,
  },
  segmentDone: {
    backgroundColor: colors.text,
  },
  segmentCurrent: {
    flex: 1.6,
    backgroundColor: colors.accent,
  },
  stepperRow: {
    flexDirection: "row",
    gap: space.s12,
    marginTop: space.s4,
  },
  inlineStepperRow: {
    flexDirection: "row",
    gap: space.s12,
  },
  inlineStepper: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  inlineStepperLabel: {
    ...type.meta,
    color: colors.text3,
    flex: 1,
  },
  // 손가락으로 누르기 충분하게 높이 44를 잡는다.
  inlineStepperButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineStepperValue: {
    ...type.label,
    color: colors.text,
    minWidth: 18,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
  cardioCompleteRow: {
    alignItems: "flex-end",
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space.s12,
  },
  completeButton: {
    flexShrink: 0,
  },
  // 세트마다 한 줄씩 세로로 쌓는다.
  timerHistory: {
    flex: 1,
    gap: 4,
  },
  timerHistoryText: {
    ...type.label,
    fontWeight: "400",
    color: colors.text2,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  panelScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  panelContent: {
    paddingHorizontal: SCREEN_HORIZONTAL_MARGIN,
    paddingTop: space.s20,
  },
  // 패널이 커져도 목록이 두세 줄은 보이게 최소 높이를 둔다.
  listSection: {
    flex: 1,
    minHeight: 180,
    paddingHorizontal: SCREEN_HORIZONTAL_MARGIN,
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingBottom: space.s12,
  },
  listHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(255, 255, 255, 0.16)",
    paddingTop: space.s16,
    paddingBottom: space.s4,
  },
  sectionTitle: {
    ...type.meta,
    color: colors.text3,
  },
  addExerciseButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.s4,
    minHeight: 28,
  },
  addExerciseButtonText: {
    ...type.label,
    color: colors.text2,
  },
  // 상자 없는 한 줄. 높이 44로 누르기 쉽게 한다.
  listItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minHeight: 44,
    gap: space.s12,
  },
  listItemName: {
    ...type.body,
    color: colors.text2,
    flexShrink: 1,
  },
  listItemNameActive: {
    color: colors.text,
    fontWeight: "600",
  },
  listItemStatus: {
    ...type.label,
    fontWeight: "400",
    color: colors.text3,
    fontVariant: ["tabular-nums"],
  },
  finishButton: {
    marginHorizontal: SCREEN_HORIZONTAL_MARGIN,
    marginBottom: space.s24,
  },
  difficultyOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.6)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
  },
  difficultyCard: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sheet,
    padding: 24,
    alignItems: "center",
    gap: 4,
  },
  difficultyTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: "600",
    textAlign: "center",
  },
  difficultySubtitle: {
    color: colors.text2,
    fontSize: 12,
    textAlign: "center",
    marginBottom: 16,
  },
  difficultyGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 10,
    marginBottom: 20,
  },
  difficultyChip: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  difficultyChipActive: {
    backgroundColor: colors.text,
  },
  difficultyChipText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  difficultyChipTextActive: {
    color: colors.onAccent,
  },
  difficultyConfirmButton: {
    width: "100%",
    backgroundColor: colors.accent,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  difficultyConfirmButtonDisabled: {
    backgroundColor: colors.track,
  },
  difficultyConfirmButtonText: {
    color: colors.onAccent,
    fontSize: 15,
    fontWeight: "700",
  },
  difficultySkipText: {
    color: colors.text3,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 14,
  },
});
