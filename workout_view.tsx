import {
  Button,
  Capsule,
  HStack,
  Image,
  NavigationStack,
  RoundedRectangle,
  ScrollView,
  Spacer,
  Text,
  TextField,
  useEffect,
  useKeyboardVisible,
  useState,
  VStack,
} from "scripting"
import { isAudioFeedbackEnabled, playGymAudioCue, setAudioFeedbackEnabled } from "./audio"
import { BikeTimerView } from "./bike_timer_view"
import {
  buildBikeSegments,
  buildExerciseDraft,
  createBikeTimerState,
  ensureDraftCoversPlan,
  formatClockSec,
  formatNum,
  parseGermanNumber,
  saveActiveDraft,
} from "./draft"
import { shortUnitLabel } from "./notion"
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

function dismissKeyboard(): void {
  try {
    Keyboard.hide()
  } catch {
    // ignore if already hidden
  }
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
  const [audioEnabled, setAudioEnabledState] = useState<boolean>(() => isAudioFeedbackEnabled())
  const keyboardVisible = useKeyboardVisible()

  function persist(next: ActiveWorkoutDraft) {
    setDraft(next)
    saveActiveDraft(next)
  }

  function toggleAudioFeedback() {
    const next = !audioEnabled
    HapticFeedback.selection()
    setAudioFeedbackEnabled(next)
    setAudioEnabledState(next)
    if (next) {
      void playGymAudioCue("rest_end", true)
    }
  }

  // Backfill untouched "0" default weights if fresh Notion history arrives while workout is open
  useEffect(() => {
    const upgraded = ensureDraftCoversPlan(draft, plan)
    if (upgraded !== draft) {
      setDraft(upgraded)
    }
  }, [plan.fetchedAt])

  // Keep iPhone screen awake while an active rest break or timed hold is counting down
  // so iOS Auto-Lock does not freeze the timer before the break-over audio signal fires
  const hasActiveCountdown = Boolean(draft.restTimer || holdTimer)
  useEffect(() => {
    Device.setWakeLockEnabled(hasActiveCountdown)
    return () => {
      Device.setWakeLockEnabled(false)
    }
  }, [hasActiveCountdown])

  // Tick timer whenever a rest timer, hold timer, or elapsed minute updates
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
      if (audioEnabled) {
        void playGymAudioCue("rest_end")
      }
      persist({ ...draft, restTimer: null })
    }
  }, [nowMs, draft.restTimer, audioEnabled])

  // Check Time-Set Hold Timer completion (e.g., 40s Dead Bugs / Side Planks)
  useEffect(() => {
    if (!holdTimer) return
    if (nowMs >= holdTimer.endAtMs) {
      HapticFeedback.notificationSuccess()
      if (audioEnabled) {
        void playGymAudioCue("phase_change")
      }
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

  const allPool: PlanExercise[] =
    plan.allExercises && plan.allExercises.length > 0
      ? plan.allExercises
      : Object.values(plan.exercisesByUnit).flat()
  const poolById = new Map<string, PlanExercise>(allPool.map((e) => [e.id, e]))
  const orderIds: string[] = Array.isArray(draft.exerciseOrderIds)
    ? draft.exerciseOrderIds
    : (plan.exercisesByUnit[draft.unit] || []).map((e) => e.id)
  const exercises: PlanExercise[] = orderIds
    .map((id) => poolById.get(id))
    .filter((x): x is PlanExercise => Boolean(x))
  const addableExercises = allPool.filter((e) => !orderIds.includes(e.id))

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
        audioEnabled={audioEnabled}
        onToggleAudio={toggleAudioFeedback}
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
    dismissKeyboard()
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
    dismissKeyboard()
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

  function addSetToExercise(ex: PlanExercise) {
    const curr = draft.exercises[ex.id]
    if (!curr) return
    HapticFeedback.selection()
    const nextNum = curr.sets.length + 1
    const lastSet = curr.sets[curr.sets.length - 1]
    const prev = plan.historyByExercise[ex.id]
    const prevSet = prev?.sets.find((ps) => ps.setNumber === nextNum)

    const weightText =
      ex.type === "Zeit"
        ? "0"
        : lastSet
          ? lastSet.weightText
          : prevSet
            ? formatNum(prevSet.weightKg)
            : "0"
    const valueText = prevSet
      ? String(Math.round(prevSet.value))
      : lastSet
        ? lastSet.valueText
        : String(ex.targetMax || ex.targetMin || 8)

    updateExerciseState(ex.id, (p) => ({
      ...p,
      sets: [
        ...p.sets,
        {
          setNumber: nextNum,
          weightText,
          valueText,
          completed: false,
          cleanPainFree: true,
        },
      ],
    }))
  }

  async function removeLastSetFromExercise(ex: PlanExercise) {
    const curr = draft.exercises[ex.id]
    if (!curr || curr.sets.length <= 1) return
    const lastSet = curr.sets[curr.sets.length - 1]
    if (lastSet?.completed) {
      const ok = await Dialog.confirm({
        title: `Satz ${lastSet.setNumber} löschen?`,
        message: "Dieser Satz ist bereits als erledigt markiert.",
        confirmLabel: "Löschen",
        cancelLabel: "Behalten",
      })
      if (!ok) return
    }
    HapticFeedback.selection()
    if (holdTimer && holdTimer.exerciseId === ex.id && holdTimer.setIndex === curr.sets.length - 1) {
      setHoldTimer(null)
    }
    updateExerciseState(ex.id, (p) => ({
      ...p,
      sets: p.sets.slice(0, -1),
    }))
  }

  function moveExerciseForToday(fromIdx: number, delta: -1 | 1) {
    const visibleIds = exercises.map((e) => e.id)
    const toIdx = fromIdx + delta
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= visibleIds.length || toIdx >= visibleIds.length) {
      return
    }
    HapticFeedback.selection()
    const nextIds = [...visibleIds]
    const tmp = nextIds[fromIdx]
    nextIds[fromIdx] = nextIds[toIdx]
    nextIds[toIdx] = tmp
    persist({
      ...draft,
      exerciseOrderIds: nextIds,
    })
  }

  async function removeExerciseForToday(ex: PlanExercise) {
    const curr = draft.exercises[ex.id]
    const hasProgress = Boolean(
      curr && (curr.cardioDone || curr.sets.some((s) => s.completed))
    )
    if (hasProgress) {
      const ok = await Dialog.confirm({
        title: "Übung für heute entfernen?",
        message: `Bei „${ex.name}“ sind schon Einträge abgehakt. Nur aus dem heutigen Training ausblenden?`,
        confirmLabel: "Entfernen",
        cancelLabel: "Behalten",
      })
      if (!ok) return
    }
    HapticFeedback.selection()
    if (holdTimer?.exerciseId === ex.id) setHoldTimer(null)
    persist({
      ...draft,
      exerciseOrderIds: orderIds.filter((id) => id !== ex.id),
      bikeTimer: draft.bikeTimer?.exerciseId === ex.id ? null : draft.bikeTimer,
    })
  }

  async function promptAddExerciseForToday() {
    if (addableExercises.length === 0) {
      await Dialog.alert({
        title: "Alle Übungen bereits aktiv",
        message: "Alle Übungen aus deiner Notion-Tabelle sind bereits im heutigen Training enthalten. Lege in Notion weitere (z. B. mit Aktiv = nein als Backup) an, um sie hier spontan auswählen zu können.",
      })
      return
    }
    const choice = await Dialog.actionSheet({
      title: "Übung für heute hinzufügen",
      message: "Aus deinem Notion-Trainingsplan wählen (ändert nicht deine Vorlage)",
      actions: addableExercises.map((e) => ({
        label: e.active ? `${e.name} · ${shortUnitLabel(e.unit)}` : `${e.name} · Backup`,
      })),
    })
    if (choice == null || choice < 0 || choice >= addableExercises.length) return
    const picked = addableExercises[choice]
    HapticFeedback.mediumImpact()
    const nextExState = draft.exercises[picked.id] || buildExerciseDraft(picked, plan)
    persist({
      ...draft,
      exerciseOrderIds: [...orderIds, picked.id],
      exercises: {
        ...draft.exercises,
        [picked.id]: nextExState,
      },
    })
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
    <NavigationStack>
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}
        background="#F5F6FA"
        navigationBarVisibility="hidden"
        toolbar={{
          keyboard: (
            <HStack alignment="center" padding={{ horizontal: 4 }}>
              <Spacer />
              <Button
                buttonStyle="borderless"
                action={() => {
                  HapticFeedback.selection()
                  dismissKeyboard()
                }}
              >
                <HStack
                  spacing={5}
                  alignment="center"
                  padding={{ horizontal: 14, vertical: 6 }}
                  background={<Capsule fill="#3B63F5" />}
                >
                  <Image systemName="return" font={12} foregroundStyle="#FFFFFF" />
                  <Text font={13} fontWeight="bold" foregroundStyle="#FFFFFF">
                    Fertig
                  </Text>
                </HStack>
              </Button>
            </HStack>
          ),
        }}
      >
        {/* Top Header */}
        <VStack
          spacing={8}
          padding={{ top: 12, bottom: 10, leading: 16, trailing: 16 }}
          background="#FFFFFF"
        >
          <HStack alignment="center" spacing={8}>
            <Button
              buttonStyle="borderless"
              action={() => {
                dismissKeyboard()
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

            {keyboardVisible ? (
              <Button
                buttonStyle="borderless"
                action={() => {
                  HapticFeedback.selection()
                  dismissKeyboard()
                }}
              >
                <HStack
                  spacing={4}
                  alignment="center"
                  padding={{ horizontal: 10, vertical: 5 }}
                  background={<Capsule fill="#3B63F5" />}
                >
                  <Image systemName="return" font={11} foregroundStyle="#FFFFFF" />
                  <Text font={12} fontWeight="bold" foregroundStyle="#FFFFFF">
                    Fertig
                  </Text>
                </HStack>
              </Button>
            ) : (
              <HStack spacing={6} alignment="center">
                <Text font={12} fontWeight="semibold" foregroundStyle="#6E7480" monospacedDigit>
                  {`${elapsedMin}m · ${doneItems}/${totalItems}`}
                </Text>
                <Button buttonStyle="borderless" action={toggleAudioFeedback}>
                  <Image
                    systemName={audioEnabled ? "speaker.wave.2.fill" : "speaker.slash.fill"}
                    font={13}
                    foregroundStyle={audioEnabled ? "#3B63F5" : "#9AA3B2"}
                    frame={{ width: 26, height: 26, alignment: "center" }}
                    background={<Capsule fill={audioEnabled ? "#E8EEFF" : "#F3F5FA"} />}
                  />
                </Button>
              </HStack>
            )}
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
      <ScrollView scrollDismissesKeyboard="interactively">
        <VStack spacing={12} padding={{ horizontal: 14, top: 12, bottom: 28 }}>
          {exercises.map((ex, exIdx) => {
            const st = draft.exercises[ex.id]
            const prev = plan.historyByExercise[ex.id]
            if (!st) return null
            const canMoveUp = exIdx > 0
            const canMoveDown = exIdx < exercises.length - 1

            if (ex.type === "Warm-up") {
              return (
                <WarmupCard
                  ex={ex}
                  checked={st.warmupChecked}
                  canMoveUp={canMoveUp}
                  canMoveDown={canMoveDown}
                  onMoveUp={() => moveExerciseForToday(exIdx, -1)}
                  onMoveDown={() => moveExerciseForToday(exIdx, 1)}
                  onToggle={() => {
                    HapticFeedback.selection()
                    updateExerciseState(ex.id, (p) => ({ ...p, warmupChecked: !p.warmupChecked }))
                  }}
                  onOpenTimer={() => {
                    persist({ ...draft, bikeTimer: createBikeTimerState(ex) })
                    setBikeOpenForId(ex.id)
                  }}
                  onRemove={() => void removeExerciseForToday(ex)}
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
                  canMoveUp={canMoveUp}
                  canMoveDown={canMoveDown}
                  onMoveUp={() => moveExerciseForToday(exIdx, -1)}
                  onMoveDown={() => moveExerciseForToday(exIdx, 1)}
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
                  onRemove={() => void removeExerciseForToday(ex)}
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
                canMoveUp={canMoveUp}
                canMoveDown={canMoveDown}
                onMoveUp={() => moveExerciseForToday(exIdx, -1)}
                onMoveDown={() => moveExerciseForToday(exIdx, 1)}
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
                onAddSet={() => addSetToExercise(ex)}
                onRemoveLastSet={() => void removeLastSetFromExercise(ex)}
                onRemoveExercise={() => void removeExerciseForToday(ex)}
              />
            )
          })}

          {/* Add Exercise From Notion Pool Button */}
          <Button
            buttonStyle="borderless"
            action={() => {
              void promptAddExerciseForToday()
            }}
          >
            <HStack
              spacing={6}
              alignment="center"
              padding={{ vertical: 13 }}
              frame={{ maxWidth: "infinity" }}
              background={<RoundedRectangle fill="#E8EEFF" cornerRadius={14} />}
            >
              <Spacer />
              <Image systemName="plus.circle.fill" font={15} foregroundStyle="#3B63F5" />
              <Text font={14} fontWeight="bold" foregroundStyle="#3B63F5">
                Übung für heute hinzufügen
              </Text>
              <Spacer />
            </HStack>
          </Button>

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
    </NavigationStack>
  )
}

function CardHeaderActions({
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onRemove,
}: {
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onRemove: () => void
}) {
  return (
    <HStack
      spacing={2}
      alignment="center"
      padding={{ horizontal: 4, vertical: 2 }}
      background={<Capsule fill="#F3F5FA" />}
    >
      <Button
        buttonStyle="borderless"
        action={() => {
          if (canMoveUp) onMoveUp()
        }}
      >
        <Image
          systemName="chevron.up"
          font={11}
          foregroundStyle={canMoveUp ? "#5A6270" : "#CDD2DC"}
          frame={{ width: 22, height: 22, alignment: "center" }}
        />
      </Button>
      <Button
        buttonStyle="borderless"
        action={() => {
          if (canMoveDown) onMoveDown()
        }}
      >
        <Image
          systemName="chevron.down"
          font={11}
          foregroundStyle={canMoveDown ? "#5A6270" : "#CDD2DC"}
          frame={{ width: 22, height: 22, alignment: "center" }}
        />
      </Button>
      <Button buttonStyle="borderless" action={onRemove}>
        <Image
          systemName="xmark"
          font={10}
          foregroundStyle="#9AA3B2"
          frame={{ width: 22, height: 22, alignment: "center" }}
        />
      </Button>
    </HStack>
  )
}

function WarmupCard({
  ex,
  checked,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onToggle,
  onOpenTimer,
  onRemove,
}: {
  ex: PlanExercise
  checked: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onToggle: () => void
  onOpenTimer: () => void
  onRemove: () => void
}) {
  return (
    <VStack
      spacing={8}
      alignment="leading"
      padding={14}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={<RoundedRectangle fill={checked ? "#EEF9F3" : "#FFFFFF"} cornerRadius={16} />}
    >
      <HStack alignment="center" spacing={6}>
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
        <CardHeaderActions
          canMoveUp={canMoveUp}
          canMoveDown={canMoveDown}
          onMoveUp={onMoveUp}
          onMoveDown={onMoveDown}
          onRemove={onRemove}
        />
      </HStack>

      <HStack alignment="center" spacing={6}>
        <Text font={14} fontWeight="bold" foregroundStyle="#1F2328" lineLimit={2}>
          {ex.name}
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
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onOpenBikeTimer,
  onToggleDone,
  onRemove,
}: {
  ex: PlanExercise
  state: DraftExerciseState
  prev: PreviousSessionSummary | undefined
  hasRunningState: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onOpenBikeTimer: () => void
  onToggleDone: () => void
  onRemove: () => void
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
      <HStack alignment="center" spacing={6}>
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
        <CardHeaderActions
          canMoveUp={canMoveUp}
          canMoveDown={canMoveDown}
          onMoveUp={onMoveUp}
          onMoveDown={onMoveDown}
          onRemove={onRemove}
        />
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
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onChangeSetField,
  onNudge,
  onToggleClean,
  onToggleSet,
  onStartHold,
  onAddSet,
  onRemoveLastSet,
  onRemoveExercise,
}: {
  ex: PlanExercise
  state: DraftExerciseState
  prev: PreviousSessionSummary | undefined
  holdTimer: ActiveHoldTimer | null
  nowMs: number
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onChangeSetField: (setIdx: number, field: "weightText" | "valueText", val: string) => void
  onNudge: (setIdx: number, field: "weightText" | "valueText", step: number) => void
  onToggleClean: (setIdx: number) => void
  onToggleSet: (setIdx: number) => void
  onStartHold: (setIdx: number, durationSec: number) => void
  onAddSet: () => void
  onRemoveLastSet: () => void
  onRemoveExercise: () => void
}) {
  const isTime = ex.type === "Zeit"
  const activeSetCount = state.sets.length
  const rangeText =
    ex.targetMin === ex.targetMax
      ? `${activeSetCount} × ${ex.targetMax}${isTime ? "s" : ""}`
      : `${activeSetCount} × ${ex.targetMin}–${ex.targetMax}${isTime ? "s" : ""}`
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
      <VStack spacing={5} alignment="leading">
        <HStack alignment="center" spacing={6}>
          <Text font={15} fontWeight="bold" foregroundStyle="#1F2328" lineLimit={2}>
            {ex.name}
          </Text>
          <Spacer />
          <CardHeaderActions
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            onMoveUp={onMoveUp}
            onMoveDown={onMoveDown}
            onRemove={onRemoveExercise}
          />
        </HStack>

        <HStack spacing={8} alignment="center">
          <Text font={12} fontWeight="semibold" foregroundStyle="#4D74FF">
            {`${rangeText} · ${restLabel}`}
          </Text>
          <Spacer />
          {prev ? (
            <Text font={11} foregroundStyle="#8E95A2">
              {`Vorher: ${prev.dateLabel}`}
            </Text>
          ) : null}
        </HStack>

        {prev?.readyToIncrease || ex.backProtection2Wk ? (
          <HStack spacing={6} alignment="center">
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
            {ex.backProtection2Wk ? (
              <Text
                font={10}
                fontWeight="semibold"
                foregroundStyle="#D1921B"
                padding={{ horizontal: 7, vertical: 3 }}
                background={<Capsule fill="#FDF1D2" />}
              >
                2-Wo. Rückenschutz
              </Text>
            ) : null}
          </HStack>
        ) : null}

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
                    submitLabel="done"
                    onSubmit={dismissKeyboard}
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
                      submitLabel="done"
                      onSubmit={dismissKeyboard}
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

      {/* Add / Remove Set Controls */}
      <HStack spacing={8} alignment="center">
        <Button buttonStyle="borderless" action={onAddSet}>
          <HStack
            spacing={4}
            alignment="center"
            padding={{ horizontal: 11, vertical: 6 }}
            background={<Capsule fill="#F1F3F8" />}
          >
            <Image systemName="plus" font={10} foregroundStyle="#3B63F5" />
            <Text font={11} fontWeight="semibold" foregroundStyle="#3B63F5">
              Satz
            </Text>
          </HStack>
        </Button>

        {state.sets.length > 1 ? (
          <Button buttonStyle="borderless" action={onRemoveLastSet}>
            <HStack
              spacing={4}
              alignment="center"
              padding={{ horizontal: 11, vertical: 6 }}
              background={<Capsule fill="#F1F3F8" />}
            >
              <Image systemName="minus" font={10} foregroundStyle="#6E7480" />
              <Text font={11} fontWeight="semibold" foregroundStyle="#6E7480">
                Letzter Satz
              </Text>
            </HStack>
          </Button>
        ) : null}

        <Spacer />
      </HStack>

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
