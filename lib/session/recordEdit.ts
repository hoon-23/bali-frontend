// 지난 기록 수정 규칙. 서버는 XP를 저장하지 않고 기록에서 매번 계산하므로, 수정으로 XP가 생기거나
// 줄지 않게 "이미 완료 기록이 있는 완료 운동"만 고칠 수 있고, 저장하는 값은 항상 1 이상이어야 한다.
import type { ApiSessionDetail, ApiSessionLogDetail } from "../../hooks/api/useSessions";

export function canEditRecords(session: Pick<ApiSessionDetail, "status" | "logs">): boolean {
  return session.status === "COMPLETED" && session.logs.some((log) => log.completed);
}

export type RecordDraft = { sets: string; reps: string; weight: string; minutes: string };

export function toRecordDraft(log: ApiSessionLogDetail): RecordDraft {
  return {
    sets: String(log.actualSets ?? log.targetSets ?? 0),
    reps: String(log.actualReps ?? log.targetReps ?? 0),
    weight: String(log.actualWeight ?? log.targetWeight ?? 0),
    minutes: String(Math.round((log.actualDurationSeconds ?? log.targetDurationSeconds ?? 0) / 60)),
  };
}

// 저장할 수 없는 값이면 null.
export function buildRecordEditPayload(
  log: ApiSessionLogDetail,
  draft: RecordDraft,
  isCardio: boolean,
  isBodyweight: boolean,
) {
  if (isCardio) {
    const minutes = Number(draft.minutes);
    if (!(minutes > 0)) return null;
    // 분 단위로 보여주므로, 분을 바꾸지 않았으면 원래 초를 그대로 둔다.
    const unchanged = draft.minutes === toRecordDraft(log).minutes && log.actualDurationSeconds != null;
    return {
      completed: true,
      actualDurationSeconds: unchanged ? log.actualDurationSeconds! : Math.round(minutes * 60),
      // 보내지 않으면 서버에서 지워지므로 기존 페이스를 그대로 싣는다.
      ...(log.actualPace ? { actualPace: log.actualPace } : {}),
    };
  }
  const sets = Number(draft.sets);
  const reps = Number(draft.reps);
  const weight = isBodyweight ? 0 : Number(draft.weight);
  if (!(Number.isInteger(sets) && sets > 0 && Number.isInteger(reps) && reps > 0 && weight >= 0)) return null;
  return {
    completed: true,
    actualSets: sets,
    actualReps: reps,
    actualWeight: weight,
    ...(log.setTimings ? { setTimings: log.setTimings } : {}),
  };
}
