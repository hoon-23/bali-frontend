import { buildRecordEditPayload, canEditRecords, toRecordDraft } from "../session/recordEdit";

const log = (over: object = {}) =>
  ({
    id: "a", exerciseId: "e", sortOrder: 0, completed: true, targetSets: 3, targetReps: 10, targetWeight: 20,
    targetDurationSeconds: null, actualSets: 3, actualReps: 10, actualWeight: 40, actualDurationSeconds: null,
    actualPace: null, setTimings: null, ...over,
  }) as any;

it("완료 기록이 있는 완료 운동만 수정할 수 있다", () => {
  expect(canEditRecords({ status: "COMPLETED", logs: [log()] })).toBe(true);
  expect(canEditRecords({ status: "COMPLETED", logs: [log({ completed: false })] })).toBe(false);
  expect(canEditRecords({ status: "ABANDONED", logs: [log()] })).toBe(false);
});

it("세트나 횟수가 0이면 저장하지 않는다(완료 기록을 지워 XP가 줄지 않게)", () => {
  expect(buildRecordEditPayload(log(), { ...toRecordDraft(log()), sets: "0" }, false, false)).toBeNull();
  expect(buildRecordEditPayload(log(), { ...toRecordDraft(log()), reps: "" }, false, false)).toBeNull();
});

it("근력 기록을 고치고, 맨몸 운동의 무게는 0으로 보낸다", () => {
  const draft = { ...toRecordDraft(log()), sets: "4", weight: "45" };
  expect(buildRecordEditPayload(log(), draft, false, false)).toEqual({ completed: true, actualSets: 4, actualReps: 10, actualWeight: 45 });
  expect(buildRecordEditPayload(log(), draft, false, true)).toMatchObject({ actualWeight: 0 });
});

it("유산소는 분을 바꾸지 않으면 원래 초를 유지한다", () => {
  const cardio = log({ actualDurationSeconds: 1234 });
  expect(buildRecordEditPayload(cardio, toRecordDraft(cardio), true, false)).toEqual({ completed: true, actualDurationSeconds: 1234 });
  expect(buildRecordEditPayload(cardio, { ...toRecordDraft(cardio), minutes: "30" }, true, false)).toEqual({ completed: true, actualDurationSeconds: 1800 });
});
