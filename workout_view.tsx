import {
  Button,
  Capsule,
  HStack,
  Image,
  RoundedRectangle,
  ScrollView,
  Spacer,
  Text,
  TextField,
  useEffect,
  useState,
  VStack,
} from "scripting"
import { BikeTimerView } from "./bike_timer_view"
import {
  buildBikeSegments,
  createBikeTimerState,
  formatClockSec,
  formatNum,
  parseGermanNumber,
  saveActiveDraft,
} from "./draft"
import {
  ActiveBikeTimerState,
  ActiveWorkoutDraft,
  DraftExerciseState,
  DraftSet,
  LoadedGymPlan,
  PlanExercise,
  PreviousSessionSummary,
} from "./types"

interface ActiveHoldTimer {
  exerciseId: string
  setIndex: number
  endAtMs: number
  restAfterSec: number
  exerciseName: string
}

export function WorkoutView({
  initialDraft,
  plan,
  finishing,
  onFinishWorkout,
  onDiscardWorkout,
  onMinimizeBack,
}: {
  initialDraft: ActiveWorkoutDraft
  plan: LoadedGymPlan
  finishing: boolean
  onFinishWorkout: (draft: ActiveWorkoutDraft) => void
  onDiscardWorkout: () => void
  onMinimizeBack: (draft: ActiveWorkoutDraft) => void
}) {
  const [draft, setDraft] = useState<ActiveWorkoutDraft>(initialDraft)
  const [bikeOpenForId, setBikeOpenForId] = useState<string | null>(
    initialDraft.bikeTimer ? initialDraft.bikeTimer.exerciseId : null
  )
  const [holdTimer, setHoldTimer] = useState<ActiveHoldTimer | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  function persist(next: ActiveWorkoutDraft) {
    setDraft(next)
    saveActiveDraft(next)
  }

  // Tick timer whenever a rest timer, hold timer, or elapsed minute updates
  const hasActiveCountdown = Boolean(draft.restTimer || holdTimer)
  useEffect(() => {
    const intervalMs = hasActiveCountdown ? 250 : 15000
    const id = setInterval(() => {
      setNowMs(Date.now())
    }, intervalMs)
    return () => clearInterval(id)
  }, [hasActiveCountdown])

  // Check Rest Timer completion
  useEffect(() => {
    if (!draft.restTimer) return
    if (nowMs >= draft.restTimer.endAtMs) {
      HapticFeedback.notificationSuccess()
      persist({ ...draft, restTimer: null })
    }
  }, [nowMs, draft.restTimer])

  // Check Time-Set Hold Timer completion (e.g., 40s Dead Bugs / Side Planks)
  useEffect(() => {
    if (!holdTimer) return
    if (nowMs >= holdTimer.endAtMs) {
      HapticFeedback.notificationSuccess()
      const targetExState = draft.exercises[holdTimer.exerciseId]
      setHoldTimer(null)
      if (targetExState) {
        const nextSets = targetExState.sets.map((s, idx) =>
          idx === holdTimer.setIndex ? { ...s, completed: true } : s
        )
        const nextRest =
          holdTimer.restAfterSec > 0
            ? {
                label: holdTimer.exerciseName,
                endAtMs: Date.now() + holdTimer.restAfterSec * 1000,
                totalSec: holdTimer.restAfterSec,
              }
            : draft.restTimer
        persist({
          ...draft,
          exercises: {
            ...draft.exercises,
            [holdTimer.exerciseId]: { ...targetExState, sets: nextSets },
          },
          restTimer: nextRest,
        })
      }
    }
  }, [nowMs, holdTimer])

  const exercises = plan.exercisesByUnit[draft.unit] || []

  // If full-screen Bike Timer is open, render it directly
  if (bikeOpenForId) {
    const bikeEx = exercises.find((e) => e.id === bikeOpenForId)
    const exDraft = draft.exercises[bikeOpenForId]
    const prev = plan.historyByExercise[bikeOpenForId]
    const prevLevel =
      prev?.sets?.[0]?.weightKg && prev.sets[0].weightKg > 0
        ? `Stufe ${formatNum(prev.sets[0].weightKg)} (${prev.dateLabel})`
        : null

    const activeBikeState: ActiveBikeTimerState =
      draft.bikeTimer && draft.bikeTimer.exerciseId === bikeOpenForId
        ? draft.bikeTimer
        : bikeEx
          ? createBikeTimerState(bikeEx)
          : {
              exerciseId: bikeOpenForId,
              exerciseName: "Indoor-Bike",
              segments: [{ kind: "zone2", label: "BIKE", subtitle: "", durationSec: 1200 }],
              currentIndex: 0,
              running: false,
              segmentEndAtMs: null,
              remainingSecWhenPaused: 1200,
            }

    return (
      <BikeTimerView
        timerState={activeBikeState}
        previousLevelHint={prevLevel}
        levelText={exDraft?.cardioLevelText ?? ""}
        onChangeLevel={(val) => {
          if (!exDraft) return
          persist({
            ...draft,
            exercises: {
              ...draft.exercises,
              [bikeOpenForId]: { ...exDraft, cardioLevelText: val },
            },
          })
        }}
        onUpdateTimer={(nextTimer) => {
          persist({ ...draft, bikeTimer: nextTimer })
        }}
        onCompleteCardio={(elapsedSec) => {
          if (exDraft) {
            persist({
              ...draft,
              bikeTimer: null,
              exercises: {
                ...draft.exercises,
                [bikeOpenForId]: {
                  ...exDraft,
                  cardioDone: true,
                  cardioDurationSec: elapsedSec,
                },
              },
            })
          }
          setBikeOpenForId(null)
        }}
        onClose={() => {
          persist({ ...draft, bikeTimer: activeBikeState })
          setBikeOpenForId(null)
        }}
      />
    )
  }

  function updateExerciseState(exId: string, updater: (prev: DraftExerciseState) => DraftExerciseState, nextRest?: ActiveWorkoutDraft["restTimer"]) {
    const curr = draft.exercises[exId]
    if (!curr) return
    const updatedEx = updater(curr)
    persist({
      ...draft,
      exercises: { ...draft.exercises, [exId]: updatedEx },
      ...(nextRest !== undefined ? { restTimer: nextRest } : {}),
    })
  }

  function toggleSetCompleted(ex: PlanExercise, setIdx: number) {
    const curr = draft.exercises[ex.id]
    if (!curr) return
    const target = curr.sets[setIdx]
    if (!target) return
    const willComplete = !target.completed
    HapticFeedback.mediumImpact()

    const nextSets = curr.sets.map((s, i) => (i === setIdx ? { ...s, completed: willComplete } : s))
    const nextRest =
      willComplete && ex.restSec > 0
        ? {
            label: ex.name,
            endAtMs: Date.now() + ex.restSec * 1000,
            totalSec: ex.restSec,
          }
        : draft.restTimer

    updateExerciseState(ex.id, (prev) => ({ ...prev, sets: nextSets }), nextRest)
  }

  function nudgeSetValue(exId: string, setIdx: number, field: "weightText" | "valueText", step: number) {
    HapticFeedback.selection()
    updateExerciseState(exId, (prev) => ({
      ...prev,
      sets: prev.sets.map((s, i) => {
        if (i !== setIdx) return s
        const nextNum = Math.max(0, parseGermanNumber(s[field]) + step)
        return { ...s, [field]: formatNum(nextNum) }
      }),
    }))
  }

  // Count completed items for top summary
  let doneItems = 0
  let totalItems = 0
  for (const ex of exercises) {
    const st = draft.exercises[ex.id]
    if (!st) continue
    if (ex.type === "Kraft" || ex.type === "Zeit") {
      totalItems += st.sets.length
      doneItems += st.sets.filter((s) => s.completed).length
    } else if (ex.type === "Intervall" || ex.type === "Ausdauer") {
      totalItems += 1
      if (st.cardioDone) doneItems += 1
    }
  }

  const elapsedMin = Math.max(1, Math.round((nowMs - draft.startedAtMs) / 60000))
  const restRemainingSec = draft.restTimer ? Math.max(0, Math.ceil((draft.restTimer.endAtMs - nowMs) / 1000)) : 0

  return (
    <VStack
      spacing={0}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}
      background="#F5F6FA"
    >
      {/* Top Header */}
      <VStack
        spacing={8}
        padding={{ top: 12, bottom: 10, leading: 16, trailing: 16 }}
        background="#FFFFFF"
      >
        <HStack alignment="center">
          <Button
            buttonStyle="borderless"
            action={() => {
              onMinimizeBack(draft)
            }}
          >
            <HStack spacing={4} alignment="center">
              <Image systemName="chevron.left" font={14} foregroundStyle="#3B63F5" />
              <Text font={14} fontWeight="medium" foregroundStyle="#3B63F5">
                Übersicht
              </Text>
            </HStack>
          </Button>

          <Spacer />

          <Text font={15} fontWeight="bold" foregroundStyle="#1F2328" lineLimit={1}>
            {draft.unit}
          </Text>

          <Spacer />

          <Text font={12} fontWeight="semibold" foregroundStyle="#6E7480" monospacedDigit>
            {`${elapsedMin} Min · ${doneItems}/${totalItems}`}
          </Text>
        </HStack>

        {/* Floating Rest Timer Bar */}
        {draft.restTimer && restRemainingSec > 0 ? (
          <HStack
            spacing={8}
            alignment="center"
            padding={{ horizontal: 12, vertical: 8 }}
            background={<RoundedRectangle fill="#E8EEFF" cornerRadius={12} />}
          >
            <Image systemName="timer" font={14} foregroundStyle="#3B63F5" />
            <Text font={13} fontWeight="bold" foregroundStyle="#3B63F5" monospacedDigit>
              {`Pause ${formatClockSec(restRemainingSec)}`}
            </Text>
            <Spacer />
            <Button
              buttonStyle="borderless"
              action={() => {
                if (!draft.restTimer) return
                HapticFeedback.selection()
                persist({
                  ...draft,
                  restTimer: {
                    ...draft.restTimer,
                    endAtMs: Math.max(Date.now() + 1000, draft.restTimer.endAtMs - 15000),
                  },
                })
              }}
            >
              <Text
                font={11}
                fontWeight="semibold"
                foregroundStyle="#3B63F5"
                padding={{ horizontal: 7, vertical: 4 }}
                background={<Capsule fill="#FFFFFF" />}
              >
                −15s
              </Text>
            </Button>
            <Button
              buttonStyle="borderless"
              action={() => {
                if (!draft.restTimer) return
                HapticFeedback.selection()
                persist({
                  ...draft,
                  restTimer: {
                    ...draft.restTimer,
                    endAtMs: draft.restTimer.endAtMs + 15000,
                  },
                })
              }}
            >
              <Text
                font={11}
                fontWeight="semibold"
                foregroundStyle="#3B63F5"
                padding={{ horizontal: 7, vertical: 4 }}
                background={<Capsule fill="#FFFFFF" />}
              >
                +15s
              </Text>
            </Button>
            <Button
              buttonStyle="borderless"
              action={() => {
                HapticFeedback.selection()
                persist({ ...draft, restTimer: null })
              }}
            >
              <Image systemName="xmark.circle.fill" font={16} foregroundStyle="#7C97FF" />
            </Button>
          </HStack>
        ) : null}
      </VStack>

      {/* Scrollable Exercise Cards */}
      <ScrollView>
        <VStack spacing={12} padding={{ horizontal: 14, top: 12, bottom: 28 }}>
          {exercises.map((ex) => {
            const st = draft.exercises[ex.id]
            const prev = plan.historyByExercise[ex.id]
            if (!st) return null

            if (ex.type === "Warm-up") {
              return (
                <WarmupCard
                  ex={ex}
                  checked={st.warmupChecked}
                  onToggle={() => {
                    HapticFeedback.selection()
                    updateExerciseState(ex.id, (p) => ({ ...p, warmupChecked: !p.warmupChecked }))
                  }}
                  onOpenTimer={() => {
                    persist({ ...draft, bikeTimer: createBikeTimerState(ex) })
                    setBikeOpenForId(ex.id)
                  }}
                />
              )
            }

            if (ex.type === "Intervall" || ex.type === "Ausdauer") {
              return (
                <CardioBlockCard
                  ex={ex}
                  state={st}
                  prev={prev}
                  hasRunningState={draft.bikeTimer?.exerciseId === ex.id}
                  onOpenBikeTimer={() => {
                    HapticFeedback.mediumImpact()
                    if (!draft.bikeTimer || draft.bikeTimer.exerciseId !== ex.id) {
                      persist({ ...draft, bikeTimer: createBikeTimerState(ex) })
                    }
                    setBikeOpenForId(ex.id)
                  }}
                  onToggleDone={() => {
                    HapticFeedback.mediumImpact()
                    updateExerciseState(ex.id, (p) => ({ ...p, cardioDone: !p.cardioDone }))
                  }}
                />
              )
            }

            return (
              <StrengthOrTimeCard
                ex={ex}
                state={st}
                prev={prev}
                holdTimer={holdTimer}
                nowMs={nowMs}
                onChangeSetField={(setIdx, field, val) => {
                  updateExerciseState(ex.id, (p) => ({
                    ...p,
                    sets: p.sets.map((s, i) => (i === setIdx ? { ...s, [field]: val } : s)),
                  }))
                }}
                onNudge={(setIdx, field, step) => nudgeSetValue(ex.id, setIdx, field, step)}
                onToggleClean={(setIdx) => {
                  HapticFeedback.selection()
                  updateExerciseState(ex.id, (p) => ({
                    ...p,
                    sets: p.sets.map((s, i) =>
                      i === setIdx ? { ...s, cleanPainFree: !s.cleanPainFree } : s
                    ),
                  }))
                }}
                onToggleSet={(setIdx) => toggleSetCompleted(ex, setIdx)}
                onStartHold={(setIdx, sec) => {
                  HapticFeedback.mediumImpact()
                  if (holdTimer && holdTimer.exerciseId === ex.id && holdTimer.setIndex === setIdx) {
                    setHoldTimer(null)
                  } else {
                    setHoldTimer({
                      exerciseId: ex.id,
                      setIndex: setIdx,
                      endAtMs: Date.now() + sec * 1000,
                      restAfterSec: ex.restSec,
                      exerciseName: ex.name,
                    })
                  }
                }}
              />
            )
          })}

          {/* Finish & Discard Actions */}
          <VStack spacing={10} padding={{ top: 8 }}>
            <Button
              buttonStyle="borderless"
              action={() => {
                if (!finishing) {
                  HapticFeedback.notificationSuccess()
                  onFinishWorkout(draft)
                }
              }}
            >
              <HStack
                spacing={8}
                alignment="center"
                padding={{ vertical: 15 }}
                frame={{ maxWidth: "infinity" }}
                background={<RoundedRectangle fill="#44A971" cornerRadius={16} />}
              >
                <Spacer />
                <Image systemName="checkmark.seal.fill" font={17} foregroundStyle="#FFFFFF" />
                <Text font={16} fontWeight="bold" foregroundStyle="#FFFFFF">
                  {finishing ? "Synchronisiere mit Notion …" : "Workout abschließen & speichern"}
                </Text>
                <Spacer />
              </HStack>
            </Button>

            <Button
              buttonStyle="borderless"
              action={async () => {
                const ok = await Dialog.confirm({
                  title: "Entwurf verwerfen?",
                  message: "Alle noch nicht gesendeten Einträge dieses laufenden Trainings werden gelöscht.",
                  confirmLabel: "Verwerfen",
                  cancelLabel: "Behalten",
                })
                if (ok) onDiscardWorkout()
              }}
            >
              <HStack padding={{ vertical: 8 }} frame={{ maxWidth: "infinity" }}>
                <Spacer />
                <Text font={13} fontWeight="medium" foregroundStyle="#E56A43">
                  Training verwerfen
                </Text>
                <Spacer />
              </HStack>
            </Button>
          </VStack>
        </VStack>
      </ScrollView>
    </VStack>
  )
}

function WarmupCard({
  ex,
  checked,
  onToggle,
  onOpenTimer,
}: {
  ex: PlanExercise
  checked: boolean
  onToggle: () => void
  onOpenTimer: () => void
}) {
  return (
    <VStack
      spacing={8}
      alignment="leading"
      padding={14}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={<RoundedRectangle fill={checked ? "#EEF9F3" : "#FFFFFF"} cornerRadius={16} />}
    >
      <HStack alignment="center">
        <Text
          font={11}
          fontWeight="bold"
          foregroundStyle="#D1921B"
          padding={{ horizontal: 8, vertical: 3 }}
          background={<Capsule fill="#FDF1D2" />}
        >
          WARM-UP
        </Text>
        <Spacer />
        {ex.warmupSec > 0 ? (
          <Button buttonStyle="borderless" action={onOpenTimer}>
            <HStack
              spacing={4}
              alignment="center"
              padding={{ horizontal: 10, vertical: 5 }}
              background={<Capsule fill="#E8EEFF" />}
            >
              <Image systemName="play.fill" font={10} foregroundStyle="#3B63F5" />
              <Text font={11} fontWeight="semibold" foregroundStyle="#3B63F5">
                {`${Math.round(ex.warmupSec / 60)} Min Timer`}
              </Text>
            </HStack>
          </Button>
        ) : null}
        <Button buttonStyle="borderless" action={onToggle}>
          <Text
            font={12}
            fontWeight="bold"
            foregroundStyle={checked ? "#2E9A62" : "#6E7480"}
            padding={{ horizontal: 10, vertical: 5 }}
            background={<Capsule fill={checked ? "#D4EFE0" : "#F1F3F8"} />}
          >
            {checked ? "Erledigt ✓" : "Abhaken"}
          </Text>
        </Button>
      </HStack>

      <Text font={14} fontWeight="bold" foregroundStyle="#1F2328">
        {ex.name}
      </Text>

      {ex.hint ? (
        <Text font={12} foregroundStyle="#6E7480" lineLimit={4}>
          {ex.hint}
        </Text>
      ) : null}
    </VStack>
  )
}

function CardioBlockCard({
  ex,
  state,
  prev,
  hasRunningState,
  onOpenBikeTimer,
  onToggleDone,
}: {
  ex: PlanExercise
  state: DraftExerciseState
  prev: PreviousSessionSummary | undefined
  hasRunningState: boolean
  onOpenBikeTimer: () => void
  onToggleDone: () => void
}) {
  const segs = buildBikeSegments(ex)
  const totalSec = segs.reduce((acc, s) => acc + s.durationSec, 0)
  const isInterval = ex.type === "Intervall"
  const prevSet = prev?.sets?.[0]

  const summaryLine = isInterval
    ? `${Math.round(ex.warmupSec / 60)}m Warm-up · ${ex.rounds} × (${ex.highSec}s Hoch / ${ex.lowSec}s Locker) · ${Math.round(ex.cooldownSec / 60)}m Cool-down`
    : `Dauer: ${Math.round(totalSec / 60)} Min.`

  return (
    <VStack
      spacing={10}
      alignment="leading"
      padding={14}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={<RoundedRectangle fill={state.cardioDone ? "#EEF9F3" : "#FFFFFF"} cornerRadius={16} />}
    >
      <HStack alignment="center">
        <Text
          font={10}
          fontWeight="bold"
          foregroundStyle={isInterval ? "#E04F2E" : "#268C64"}
          padding={{ horizontal: 8, vertical: 3 }}
          background={<Capsule fill={isInterval ? "#FDE8E1" : "#DEF3E7"} />}
        >
          {isInterval ? "BIKE · INTERVALLE" : "BIKE · ZONE 2"}
        </Text>
        <Spacer />
        <Text font={12} fontWeight="semibold" foregroundStyle="#6E7480" monospacedDigit>
          {`Gesamt ${formatClockSec(totalSec)}`}
        </Text>
      </HStack>

      <Text font={15} fontWeight="bold" foregroundStyle="#1F2328">
        {ex.name}
      </Text>

      <Text font={12} fontWeight="medium" foregroundStyle="#4B5563">
        {summaryLine}
      </Text>

      {prevSet ? (
        <Text font={11} foregroundStyle="#6E7480">
          {prevSet.weightKg > 0
            ? `Letztes Mal (${prev?.dateLabel}): Stufe ${formatNum(prevSet.weightKg)} · ${Math.round(prevSet.value / 60)} Min.`
            : `Letztes Mal (${prev?.dateLabel}): ${Math.round(prevSet.value / 60)} Min. erledigt`}
        </Text>
      ) : null}

      <HStack spacing={8} alignment="center">
        <Button buttonStyle="borderless" action={onOpenBikeTimer}>
          <HStack
            spacing={6}
            alignment="center"
            padding={{ vertical: 11, horizontal: 14 }}
            frame={{ maxWidth: "infinity" }}
            background={<RoundedRectangle fill={isInterval ? "#FDE8E1" : "#E8EEFF"} cornerRadius={12} />}
          >
            <Spacer />
            <Image
              systemName="play.circle.fill"
              font={16}
              foregroundStyle={isInterval ? "#E04F2E" : "#3B63F5"}
            />
            <Text
              font={13}
              fontWeight="bold"
              foregroundStyle={isInterval ? "#E04F2E" : "#3B63F5"}
            >
              {hasRunningState ? "Laufenden Rad-Timer öffnen" : "Rad-Timer starten"}
            </Text>
            <Spacer />
          </HStack>
        </Button>

        <Button buttonStyle="borderless" action={onToggleDone}>
          <Text
            font={13}
            fontWeight="bold"
            foregroundStyle={state.cardioDone ? "#2E9A62" : "#6E7480"}
            padding={{ horizontal: 12, vertical: 11 }}
            background={<RoundedRectangle fill={state.cardioDone ? "#D4EFE0" : "#F1F3F8"} cornerRadius={12} />}
          >
            {state.cardioDone ? "✓" : "○"}
          </Text>
        </Button>
      </HStack>
    </VStack>
  )
}

function StrengthOrTimeCard({
  ex,
  state,
  prev,
  holdTimer,
  nowMs,
  onChangeSetField,
  onNudge,
  onToggleClean,
  onToggleSet,
  onStartHold,
}: {
  ex: PlanExercise
  state: DraftExerciseState
  prev: PreviousSessionSummary | undefined
  holdTimer: ActiveHoldTimer | null
  nowMs: number
  onChangeSetField: (setIdx: number, field: "weightText" | "valueText", val: string) => void
  onNudge: (setIdx: number, field: "weightText" | "valueText", step: number) => void
  onToggleClean: (setIdx: number) => void
  onToggleSet: (setIdx: number) => void
  onStartHold: (setIdx: number, durationSec: number) => void
}) {
  const isTime = ex.type === "Zeit"
  const rangeText =
    ex.targetMin === ex.targetMax
      ? `${ex.sets} × ${ex.targetMax}${isTime ? "s" : ""}`
      : `${ex.sets} × ${ex.targetMin}–${ex.targetMax}${isTime ? "s" : ""}`
  const restLabel = ex.restSec >= 60 ? `${formatClockSec(ex.restSec)} Pause` : `${ex.restSec}s Pause`
  const anyCurrentPainFlag = state.sets.some((s) => !s.cleanPainFree)

  return (
    <VStack
      spacing={9}
      alignment="leading"
      padding={14}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={<RoundedRectangle fill="#FFFFFF" cornerRadius={16} />}
    >
      {/* Title & Badges */}
      <VStack spacing={4} alignment="leading">
        <HStack alignment="center" spacing={6}>
          <Text font={15} fontWeight="bold" foregroundStyle="#1F2328" lineLimit={2}>
            {ex.name}
          </Text>
          <Spacer />
          {prev?.readyToIncrease ? (
            <Text
              font={10}
              fontWeight="bold"
              foregroundStyle="#2E9A62"
              padding={{ horizontal: 8, vertical: 3 }}
              background={<Capsule fill="#DEF3E7" />}
            >
              ↑ Steigerung bereit
            </Text>
          ) : null}
        </HStack>

        <HStack spacing={8} alignment="center">
          <Text font={12} fontWeight="semibold" foregroundStyle="#4D74FF">
            {`${rangeText} · ${restLabel}`}
          </Text>
          {ex.backProtection2Wk ? (
            <Text
              font={10}
              fontWeight="semibold"
              foregroundStyle="#D1921B"
              padding={{ horizontal: 7, vertical: 2 }}
              background={<Capsule fill="#FDF1D2" />}
            >
              2-Wo. Rückenschutz
            </Text>
          ) : null}
          <Spacer />
          {prev ? (
            <Text font={11} foregroundStyle="#8E95A2">
              {`Vorher: ${prev.dateLabel}`}
            </Text>
          ) : null}
        </HStack>

        {ex.hint ? (
          <Text font={11} foregroundStyle="#6E7480" lineLimit={3}>
            {ex.hint}
          </Text>
        ) : null}
      </VStack>

      {/* Column Headers */}
      <HStack spacing={6} alignment="center" padding={{ horizontal: 4 }}>
        <Text font={10} fontWeight="semibold" foregroundStyle="#8E95A2" frame={{ width: 22, alignment: "leading" }}>
          #
        </Text>
        <Text font={10} fontWeight="semibold" foregroundStyle="#8E95A2" frame={{ width: 78, alignment: "leading" }}>
          VORHER
        </Text>
        <Spacer />
        {!isTime ? (
          <Text font={10} fontWeight="semibold" foregroundStyle="#8E95A2" frame={{ width: 64, alignment: "center" }}>
            KG
          </Text>
        ) : null}
        <Text font={10} fontWeight="semibold" foregroundStyle="#8E95A2" frame={{ width: isTime ? 92 : 76, alignment: "center" }}>
          {isTime ? "SEKUNDEN" : "WDH."}
        </Text>
        <Text font={10} fontWeight="semibold" foregroundStyle="#8E95A2" frame={{ width: ex.backProtection2Wk ? 64 : 34, alignment: "trailing" }}>
          OK
        </Text>
      </HStack>

      {/* Set Rows */}
      <VStack spacing={6}>
        {state.sets.map((s: DraftSet, idx: number) => {
          const prevSet =
            prev?.sets.find((ps) => ps.setNumber === s.setNumber) ||
            (prev && prev.sets.length > 0 ? prev.sets[Math.min(idx, prev.sets.length - 1)] : undefined)

          const prevText = prevSet
            ? isTime
              ? `${Math.round(prevSet.value)}s`
              : `${formatNum(prevSet.weightKg)} × ${Math.round(prevSet.value)}`
            : "—"

          const isHoldingThis =
            holdTimer != null && holdTimer.exerciseId === ex.id && holdTimer.setIndex === idx
          const holdRemSec = isHoldingThis
            ? Math.max(0, Math.ceil((holdTimer.endAtMs - nowMs) / 1000))
            : 0

          return (
            <HStack
              spacing={6}
              alignment="center"
              padding={{ horizontal: 8, vertical: 6 }}
              background={
                <RoundedRectangle
                  fill={!s.cleanPainFree ? "#FEF4F1" : s.completed ? "#EEF9F3" : "#F6F7FB"}
                  cornerRadius={10}
                />
              }
            >
              <Text
                font={12}
                fontWeight="bold"
                foregroundStyle={s.completed ? "#2E9A62" : "#6E7480"}
                monospacedDigit
                frame={{ width: 18, alignment: "leading" }}
              >
                {String(s.setNumber)}
              </Text>

              <Text
                font={11}
                fontWeight="medium"
                foregroundStyle="#6E7480"
                lineLimit={1}
                minScaleFactor={0.75}
                monospacedDigit
                frame={{ width: 78, alignment: "leading" }}
              >
                {prevText}
              </Text>

              <Spacer />

              {!isTime ? (
                <HStack
                  padding={{ horizontal: 6, vertical: 4 }}
                  frame={{ width: 62 }}
                  background={<RoundedRectangle fill="#FFFFFF" cornerRadius={7} />}
                >
                  <TextField
                    title="kg"
                    prompt="kg"
                    value={s.weightText}
                    onChanged={(v) => onChangeSetField(idx, "weightText", v)}
                    keyboardType="decimalPad"
                  />
                </HStack>
              ) : null}

              {isTime ? (
                <Button
                  buttonStyle="borderless"
                  action={() => onStartHold(idx, Math.max(5, Math.round(parseGermanNumber(s.valueText) || ex.targetMax)))}
                >
                  <HStack
                    spacing={4}
                    alignment="center"
                    padding={{ horizontal: 8, vertical: 5 }}
                    frame={{ width: 92 }}
                    background={<RoundedRectangle fill={isHoldingThis ? "#FDE8E1" : "#E8EEFF"} cornerRadius={7} />}
                  >
                    <Image
                      systemName={isHoldingThis ? "stop.fill" : "play.fill"}
                      font={10}
                      foregroundStyle={isHoldingThis ? "#E04F2E" : "#3B63F5"}
                    />
                    <Text
                      font={12}
                      fontWeight="bold"
                      foregroundStyle={isHoldingThis ? "#E04F2E" : "#3B63F5"}
                      monospacedDigit
                    >
                      {isHoldingThis ? `${holdRemSec}s` : `${s.valueText}s`}
                    </Text>
                  </HStack>
                </Button>
              ) : (
                <HStack spacing={2} alignment="center">
                  <Button buttonStyle="borderless" action={() => onNudge(idx, "valueText", -1)}>
                    <Text
                      font={13}
                      fontWeight="bold"
                      foregroundStyle="#6E7480"
                      frame={{ width: 20, height: 26, alignment: "center" }}
                      background={<RoundedRectangle fill="#FFFFFF" cornerRadius={6} />}
                    >
                      −
                    </Text>
                  </Button>
                  <HStack
                    padding={{ horizontal: 4, vertical: 4 }}
                    frame={{ width: 34 }}
                    background={<RoundedRectangle fill="#FFFFFF" cornerRadius={7} />}
                  >
                    <TextField
                      title="Wdh"
                      prompt="0"
                      value={s.valueText}
                      onChanged={(v) => onChangeSetField(idx, "valueText", v)}
                      keyboardType="numberPad"
                    />
                  </HStack>
                  <Button buttonStyle="borderless" action={() => onNudge(idx, "valueText", 1)}>
                    <Text
                      font={13}
                      fontWeight="bold"
                      foregroundStyle="#6E7480"
                      frame={{ width: 20, height: 26, alignment: "center" }}
                      background={<RoundedRectangle fill="#FFFFFF" cornerRadius={6} />}
                    >
                      +
                    </Text>
                  </Button>
                </HStack>
              )}

              {ex.backProtection2Wk ? (
                <Button buttonStyle="borderless" action={() => onToggleClean(idx)}>
                  <Image
                    systemName={s.cleanPainFree ? "shield.checkered" : "exclamationmark.triangle.fill"}
                    font={13}
                    foregroundStyle={s.cleanPainFree ? "#9AA3B2" : "#E56A43"}
                    frame={{ width: 24, height: 28, alignment: "center" }}
                  />
                </Button>
              ) : null}

              <Button buttonStyle="borderless" action={() => onToggleSet(idx)}>
                <Text
                  font={13}
                  fontWeight="bold"
                  foregroundStyle={s.completed ? "#2E9A62" : "#6E7480"}
                  frame={{ width: 32, height: 28, alignment: "center" }}
                  background={
                    <RoundedRectangle
                      fill={s.completed ? "#D4EFE0" : "#FFFFFF"}
                      cornerRadius={8}
                    />
                  }
                >
                  ✓
                </Text>
              </Button>
            </HStack>
          )
        })}
      </VStack>

      {anyCurrentPainFlag || prev?.hadPainWarning ? (
        <HStack
          spacing={6}
          alignment="center"
          padding={{ horizontal: 10, vertical: 7 }}
          background={<RoundedRectangle fill="#FDE8E1" cornerRadius={10} />}
        >
          <Image systemName="exclamationmark.triangle.fill" font={12} foregroundStyle="#E56A43" />
          <Text font={11} fontWeight="medium" foregroundStyle="#9E2F12" lineLimit={2}>
            {anyCurrentPainFlag
              ? "Warnsignal Rücken markiert: Satz bei Schmerz sofort beenden & nächste Woche nicht steigern."
              : "Hinweis: Letztes Mal wurde ein Satz als unsauber/Rücken markiert – Gewicht heute konservativ halten."}
          </Text>
        </HStack>
      ) : null}
    </VStack>
  )
}
