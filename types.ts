export type ExerciseType = "Warm-up" | "Kraft" | "Zeit" | "Intervall" | "Ausdauer"

export interface PlanExercise {
  id: string
  name: string
  unit: string
  order: number
  type: ExerciseType
  active: boolean
  sets: number
  targetMin: number
  targetMax: number
  restSec: number
  backProtection2Wk: boolean
  warmupSec: number
  rounds: number
  highSec: number
  lowSec: number
  cooldownSec: number
  hint: string
}

export interface LoggedSetEntry {
  sessionId: string
  dateIso: string
  exerciseId: string
  setNumber: number
  weightKg: number
  value: number
  cleanPainFree: boolean
  note: string
}

export interface PreviousSessionSummary {
  dateLabel: string
  sets: {
    setNumber: number
    weightKg: number
    value: number
    cleanPainFree: boolean
    note: string
  }[]
  readyToIncrease: boolean
  hadPainWarning: boolean
}

export interface WeekWorkoutDay {
  dayLabel: string
  isToday: boolean
  unitsDone: string[]
}

export interface LoadedGymPlan {
  units: string[]
  exercisesByUnit: Record<string, PlanExercise[]>
  allExercises: PlanExercise[]
  historyByExercise: Record<string, PreviousSessionSummary>
  thisWeekDays: WeekWorkoutDay[]
  fetchedAt: number
}

export interface DraftSet {
  setNumber: number
  weightText: string
  valueText: string
  completed: boolean
  cleanPainFree: boolean
}

export interface DraftExerciseState {
  exerciseId: string
  warmupChecked: boolean
  sets: DraftSet[]
  cardioDone: boolean
  cardioLevelText: string
  cardioDurationSec: number
  note: string
}

export type BikePhaseKind = "warmup" | "high" | "low" | "cooldown" | "zone2"

export interface BikeSegment {
  kind: BikePhaseKind
  label: string
  subtitle: string
  durationSec: number
  round?: number
  totalRounds?: number
}

export interface ActiveRestTimer {
  label: string
  endAtMs: number
  totalSec: number
}

export interface ActiveBikeTimerState {
  exerciseId: string
  exerciseName: string
  segments: BikeSegment[]
  currentIndex: number
  running: boolean
  segmentEndAtMs: number | null
  remainingSecWhenPaused: number
}

export interface ActiveWorkoutDraft {
  sessionId: string
  unit: string
  startedAtMs: number
  exerciseOrderIds: string[]
  exercises: Record<string, DraftExerciseState>
  restTimer: ActiveRestTimer | null
  bikeTimer: ActiveBikeTimerState | null
}

export interface PendingWorkoutUpload {
  sessionId: string
  unit: string
  finishedAtIso: string
  entries: LoggedSetEntry[]
}
