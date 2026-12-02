// Canonical Flashcard SM-2 algorithm and sync merge helpers shared with
// `docs/flashcard-spec.md` and verified against `shared/flashcard-vectors.json`.

export const DAY_MS = 86_400_000;
export const DEFAULT_NEW_PER_DAY = 20;
export const MASTERED_IVL_DAYS = 21;

export type SrsGrade = 0 | 1 | 2 | 3;

export type SrsState = {
  algo: "sm2";
  reps: number;
  ivl: number;
  ease: number;
  due: number;
  lapses: number;
  last_reviewed_at: number;
};

export type SyncCard = {
  key: string;
  front: string;
  back: string;
  detail: string;
  from: string;
  to: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  srs: SrsState | null;
};

export type DailyStat = {
  day: string;
  reviewed: number;
  correct: number;
  new_learned: number;
  updated_at?: number;
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function cardKey(front: string, to: string): string {
  return `${to.trim().toLowerCase()}|${front.trim().toLowerCase()}`;
}

export function sm2Next(srs: SrsState | null | undefined, grade: SrsGrade, now: number = Date.now()): SrsState {
  const reps = srs?.reps ?? 0;
  let ivl = srs?.ivl ?? 0;
  let ease = srs?.ease ?? 2.5;
  const lapses = srs?.lapses ?? 0;

  if (grade === 0) {
    return {
      algo: "sm2",
      reps: 0,
      ivl: 0,
      ease: round2(Math.max(1.3, ease - 0.2)),
      due: now + 60_000,
      lapses: lapses + 1,
      last_reviewed_at: now,
    };
  }

  if (grade === 1) {
    ivl = round1(Math.max(1, ivl * 1.2));
    ease = round2(Math.max(1.3, ease - 0.15));
  } else if (grade === 2) {
    ivl = reps === 0 ? 1 : reps === 1 ? 3 : round1(ivl * ease);
    ease = round2(ease);
  } else {
    ivl = reps === 0 ? 4 : round1(Math.max(ivl * ease * 1.3, 4));
    ease = round2(Math.min(5.0, ease + 0.15));
  }

  return {
    algo: "sm2",
    reps: reps + 1,
    ivl,
    ease,
    due: now + Math.round(ivl * DAY_MS),
    lapses,
    last_reviewed_at: now,
  };
}

export function mergeSrs(a: SrsState | null | undefined, b: SrsState | null | undefined): SrsState | null {
  if (!a) return b ?? null;
  if (!b) return a;
  if (b.last_reviewed_at !== a.last_reviewed_at) {
    return b.last_reviewed_at > a.last_reviewed_at ? b : a;
  }
  if (b.reps !== a.reps) {
    return b.reps > a.reps ? b : a;
  }
  return b.lapses > a.lapses ? b : a;
}

export function mergeCard(local: SyncCard, remote: SyncCard): SyncCard {
  const remoteWinsText =
    remote.updated_at > local.updated_at ||
    (remote.updated_at === local.updated_at &&
      remote.deleted_at != null &&
      (local.deleted_at == null || remote.deleted_at > local.deleted_at));

  const winner = remoteWinsText ? remote : local;
  const created_at =
    local.created_at > 0 && remote.created_at > 0
      ? Math.min(local.created_at, remote.created_at)
      : local.created_at || remote.created_at;

  return {
    key: winner.key || cardKey(winner.front, winner.to),
    front: winner.front,
    back: winner.back,
    detail: winner.detail,
    from: winner.from,
    to: winner.to,
    created_at,
    updated_at: Math.max(local.updated_at, remote.updated_at),
    deleted_at: winner.deleted_at ?? null,
    srs: mergeSrs(local.srs, remote.srs),
  };
}

export function formatInterval(ivl: number, lang: "vi" | "en" = "vi"): string {
  if (lang === "en") {
    return ivl === 0 ? "<1 min" : ivl < 30 ? `${Math.round(ivl)}d` : `${Math.round(ivl / 30)}mo`;
  }
  return ivl === 0 ? "<1 phút" : ivl < 30 ? `${Math.round(ivl)} ngày` : `${Math.round(ivl / 30)} tháng`;
}
