// 네이티브 저장소의 동작을 흉내 낸다: rev는 저장할 때마다 1 늘고, plan을 지우면 다시 1부터 시작한다.
const mockNative = {
  plan: null as Record<string, any> | null,
  listener: () => {},
};

jest.mock("../../modules/swayt-live-activity", () => ({
  liveActivity: {
    readPlan: () => (mockNative.plan ? JSON.stringify(mockNative.plan) : null),
    syncPlan: async (json: string | null) => {
      mockNative.plan = json ? { ...JSON.parse(json), rev: (mockNative.plan?.rev ?? 0) + 1, updatedBy: "app" } : null;
    },
    appendDebugLog: () => {},
    onPlanChanged: (listener: () => void) => {
      mockNative.listener = listener;
      return () => {};
    },
  },
}));
jest.mock("../api/client", () => ({ apiClient: { patch: jest.fn(async () => ({})) } }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

import { startLiveActivitySync } from "../session/liveActivitySync";
import { type ExerciseLog, useWorkoutSessionStore } from "../../store/workoutSessionStore";

const log = (id: string): ExerciseLog => ({
  id, exerciseId: id, name: id, sortOrder: 0, targetSets: 3, targetReps: 10, targetWeight: 20,
  targetDurationSeconds: 0, actualSets: "0", actualReps: "10", actualWeight: "20", actualDurationSeconds: "0",
  completed: false, setTimings: [], durationStartedAt: null, setStartedAt: null, setReminderId: null,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// 잠금화면 버튼으로 첫 종목을 완료한다.
async function completeOnLockScreen() {
  const plan = mockNative.plan!;
  mockNative.plan = {
    ...plan,
    logs: plan.logs.map((item: ExerciseLog, i: number) => (i === 0 ? { ...item, completed: true } : item)),
    rev: plan.rev + 1,
    updatedBy: "widget",
  };
  mockNative.listener();
  await flush();
}

const firstCompleted = () => useWorkoutSessionStore.getState().logs[0].completed;

it("같은 앱 실행에서 두 번째 운동의 잠금화면 변경도 앱에 반영한다", async () => {
  await useWorkoutSessionStore.persist.rehydrate();
  const stop = startLiveActivitySync();
  const store = useWorkoutSessionStore.getState();

  // 첫 운동: 화면에서 값을 여러 번 바꿔 rev를 키운 뒤 잠금화면에서 완료한다.
  store.startSession("s1", [log("a"), log("b")], true);
  for (const weight of ["21", "22", "23", "24", "25"]) {
    useWorkoutSessionStore.getState().updateField("b", "actualWeight", weight);
    await flush();
  }
  await completeOnLockScreen();
  expect(firstCompleted()).toBe(true);
  useWorkoutSessionStore.getState().endSession();
  await flush();

  // 두 번째 운동: rev가 다시 작은 값부터 시작한다.
  useWorkoutSessionStore.getState().startSession("s2", [log("c"), log("d")], true);
  await flush();
  await completeOnLockScreen();
  expect(firstCompleted()).toBe(true);
  stop();
});
