import {
  ActiveBikeTimerState,
  ActiveWorkoutDraft,
  BikeSegment,
  DraftExerciseState,
  DraftSet,
  LoadedGymPlan,
  LoggedSetEntry,
  PendingWorkoutUpload,
  PlanExercise,
} from "./types"

export const ACTIVE_DRAFT_KEY = "notion.gym-tracker.active-draft.v1"

export function getActiveDraft(): ActiveWorkoutDraft | null {
  return Storage.get<ActiveWorkoutDraft>(ACTIVE_DRAFT_KEY)
}

export function saveActiveDraft(draft: ActiveWorkoutDraft | null): void {
  if (!draft) {
    Storage.remove(ACTIVE_DRAFT_KEY)
  } else {
    Storage.set(ACTIVE_DRAFT_KEY, draft)
  }
}

export function formatClockSec(totalSec: number): string {
  const clamped = Math.max(0, Math.ceil(totalSec))
  const m = Math.floor(clamped / 60)
  const s = clamped % 60
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
}

export function formatNum(n: number): string {
  if (!Number.isFinite(n)) return "0"
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace(".", ",")
}

export function parseGermanNumber(text: string): number {
  const normalized = text.trim().replace(",", ".")
  const val = parseFloat(normalized)
  return Number.isFinite(val) && val >= 0 ? val : 0
}

export function buildExerciseDraft(ex: PlanExercise, plan: LoadedGymPlan): DraftExerciseState {
  const prev = plan.historyByExercise[ex.id]
  const sets: DraftSet[] = []

  if (ex.type === "Kraft" || ex.type === "Zeit") {
    for (let idx = 0; idx < ex.sets; idx++) {
      const prevSet =
        prev?.sets.find((s) => s.setNumber === idx + 1) ||
        (prev && prev.sets.length > 0 ? prev.sets[prev.sets.length - 1] : undefined)

      const defaultWeight = prevSet ? formatNum(prevSet.weightKg) : "0"
      const defaultVal = prevSet
        ? String(Math.round(prevSet.value))
        : String(ex.targetMax || ex.targetMin || 8)

      sets.push({
        setNumber: idx + 1,
        weightText: ex.type === "Zeit" ? "0" : defaultWeight,
        valueText: defaultVal,
        completed: false,
        cleanPainFree: true,
      })
    }
  }

  const prevCardioLevel =
    (ex.type === "Intervall" || ex.type === "Ausdauer") && prev?.sets?.[0]?.weightKg
      ? formatNum(prev.sets[0].weightKg)
      : ""

  const totalBikeSec = buildBikeSegments(ex).reduce((acc, seg) => acc + seg.durationSec, 0)

  return {
    exerciseId: ex.id,
    warmupChecked: false,
    sets,
    cardioDone: false,
    cardioLevelText: prevCardioLevel,
    cardioDurationSec: totalBikeSec,
    note: "",
  }
}

export function createWorkoutDraft(unit: string, plan: LoadedGymPlan): ActiveWorkoutDraft {
  const dayIso = new Date().toISOString().slice(0, 10)
  const slug = unit.replace(/[^A-Za-z0-9]+/g, "")
  const sessionId = `${dayIso}-${slug}-${Date.now().toString(36).slice(-4)}`

  const routineList = plan.exercisesByUnit[unit] || []
  const exerciseOrderIds = routineList.map((ex) => ex.id)
  const exercises: Record<string, DraftExerciseState> = {}
  for (const ex of routineList) {
    exercises[ex.id] = buildExerciseDraft(ex, plan)
  }

  const draft: ActiveWorkoutDraft = {
    sessionId,
    unit,
    startedAtMs: Date.now(),
    exerciseOrderIds,
    exercises,
    restTimer: null,
    bikeTimer: null,
  }
  saveActiveDraft(draft)
  return draft
}

export function ensureDraftCoversPlan(draft: ActiveWorkoutDraft, plan: LoadedGymPlan): ActiveWorkoutDraft {
  let changed = false
  let exerciseOrderIds = draft.exerciseOrderIds
  if (!Array.isArray(exerciseOrderIds)) {
    exerciseOrderIds = (plan.exercisesByUnit[draft.unit] || []).map((e) => e.id)
    changed = true
  }

  const allPool =
    plan.allExercises && plan.allExercises.length > 0
      ? plan.allExercises
      : Object.values(plan.exercisesByUnit).flat()
  const exById = new Map(allPool.map((e) => [e.id, e]))

  // Backfill untouched "0" default weights/levels when fresh Notion history arrives after draft start
  const nextExercises: Record<string, DraftExerciseState> = { ...draft.exercises }
  for (const [exId, exState] of Object.entries(draft.exercises)) {
    const prev = plan.historyByExercise[exId]
    const planEx = exById.get(exId)
    if (!prev || !planEx || prev.sets.length === 0) continue

    if (
      planEx.type === "Kraft" &&
      !exState.sets.some((s) => s.completed) &&
      exState.sets.every((s) => s.weightText === "0" || s.weightText.trim() === "")
    ) {
      let setUpdated = false
      const updatedSets = exState.sets.map((s, idx) => {
        const prevSet =
          prev.sets.find((ps) => ps.setNumber === s.setNumber) ||
          prev.sets[Math.min(idx, prev.sets.length - 1)]
        if (!prevSet || prevSet.weightKg <= 0) return s
        setUpdated = true
        return {
          ...s,
          weightText: formatNum(prevSet.weightKg),
          valueText: String(Math.round(prevSet.value)),
        }
      })
      if (setUpdated) {
        nextExercises[exId] = { ...exState, sets: updatedSets }
        changed = true
      }
    } else if (
      (planEx.type === "Intervall" || planEx.type === "Ausdauer") &&
      !exState.cardioDone &&
      exState.cardioLevelText.trim() === "" &&
      prev.sets[0]?.weightKg > 0
    ) {
      nextExercises[exId] = {
        ...exState,
        cardioLevelText: formatNum(prev.sets[0].weightKg),
      }
      changed = true
    }
  }

  if (!changed) {
    return draft
  }

  const updated: ActiveWorkoutDraft = {
    ...draft,
    exerciseOrderIds,
    exercises: nextExercises,
  }
  saveActiveDraft(updated)
  return updated
}

export function buildBikeSegments(ex: PlanExercise): BikeSegment[] {
  const segs: BikeSegment[] = []

  if (ex.type === "Warm-up") {
    segs.push({
      kind: "warmup",
      label: "WARM-UP",
      subtitle: ex.hint || "Locker einfahren & mobilisieren",
      durationSec: ex.warmupSec > 0 ? ex.warmupSec : 300,
    })
    return segs
  }

  if (ex.type === "Ausdauer") {
    if (ex.warmupSec > 0) {
      segs.push({
        kind: "warmup",
        label: "EINFAHREN",
        subtitle: "Locker auf Kadenz kommen",
        durationSec: ex.warmupSec,
      })
    }
    segs.push({
      kind: "zone2",
      label: "ZONE 2 · KONSTANT",
      subtitle: ex.hint || "80–90 RPM · 65–75 % HFmax (Sprechen möglich)",
      durationSec: ex.highSec > 0 ? ex.highSec : 2100,
    })
    if (ex.cooldownSec > 0) {
      segs.push({
        kind: "cooldown",
        label: "COOL-DOWN",
        subtitle: "Locker ausfahren",
        durationSec: ex.cooldownSec,
      })
    }
    return segs
  }

  // Intervall (4-Phasen: Aufwärmen -> N x [Hohe Intensität / Wenig Intensität] -> Cool-down)
  if (ex.warmupSec > 0) {
    segs.push({
      kind: "warmup",
      label: "AUFWÄRMEN",
      subtitle: "Locker einfahren · Beine auf Temperatur bringen",
      durationSec: ex.warmupSec,
    })
  }

  const totalRounds = Math.max(1, ex.rounds)
  const highSubtitle = ex.hint ? ex.hint.split("(")[0].trim() : "65–75 RPM · Hoher Widerstand"

  for (let r = 1; r <= totalRounds; r++) {
    segs.push({
      kind: "high",
      label: "HOHE INTENSITÄT",
      subtitle: highSubtitle || "65–75 RPM · Druckvoll & gleichmäßig",
      durationSec: ex.highSec > 0 ? ex.highSec : 45,
      round: r,
      totalRounds,
    })
    if (ex.lowSec > 0) {
      segs.push({
        kind: "low",
        label: "WENIG INTENSITÄT",
        subtitle: "Widerstand raus · locker weiterkurbeln & atmen",
        durationSec: ex.lowSec,
        round: r,
        totalRounds,
      })
    }
  }

  if (ex.cooldownSec > 0) {
    segs.push({
      kind: "cooldown",
      label: "COOL-DOWN",
      subtitle: "Locker ausfahren · Puls senken",
      durationSec: ex.cooldownSec,
    })
  }

  return segs
}

export function createBikeTimerState(ex: PlanExercise): ActiveBikeTimerState {
  const segments = buildBikeSegments(ex)
  const firstDur = segments[0]?.durationSec ?? 60
  return {
    exerciseId: ex.id,
    exerciseName: ex.name,
    segments,
    currentIndex: 0,
    running: false,
    segmentEndAtMs: null,
    remainingSecWhenPaused: firstDur,
  }
}

export function buildUploadFromDraft(
  draft: ActiveWorkoutDraft,
  exercises: PlanExercise[]
): PendingWorkoutUpload {
  const finishedAtIso = new Date().toISOString()
  const entries: LoggedSetEntry[] = []

  for (const ex of exercises) {
    const st = draft.exercises[ex.id]
    if (!st) continue

    if (ex.type === "Kraft" || ex.type === "Zeit") {
      for (const s of st.sets) {
        if (!s.completed) continue
        entries.push({
          sessionId: draft.sessionId,
          dateIso: finishedAtIso,
          exerciseId: ex.id,
          setNumber: s.setNumber,
          weightKg: ex.type === "Zeit" ? 0 : parseGermanNumber(s.weightText),
          value: Math.round(parseGermanNumber(s.valueText)),
          cleanPainFree: s.cleanPainFree,
          note: st.note.trim(),
        })
      }
    } else if ((ex.type === "Intervall" || ex.type === "Ausdauer") && st.cardioDone) {
      entries.push({
        sessionId: draft.sessionId,
        dateIso: finishedAtIso,
        exerciseId: ex.id,
        setNumber: 1,
        weightKg: parseGermanNumber(st.cardioLevelText),
        value: st.cardioDurationSec,
        cleanPainFree: true,
        note: st.note.trim(),
      })
    }
  }

  return {
    sessionId: draft.sessionId,
    unit: draft.unit,
    finishedAtIso,
    entries,
  }
}
