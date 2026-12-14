import {
  Button,
  Capsule,
  HStack,
  Image,
  Navigation,
  NavigationStack,
  RoundedRectangle,
  ScrollView,
  Script,
  SecureField,
  Spacer,
  Text,
  TextField,
  Toggle,
  useEffect,
  useState,
  VStack,
  Widget,
} from "scripting"
import { isAudioFeedbackEnabled, playGymAudioCue, setAudioFeedbackEnabled } from "./audio"
import {
  buildUploadFromDraft,
  createWorkoutDraft,
  ensureDraftCoversPlan,
  getActiveDraft,
  saveActiveDraft,
} from "./draft"
import {
  autoCreateAndSeedGymDatabases,
  discoverParentPageId,
  extractNotionId,
  fetchGymPlanAndHistory,
  findExistingGymDatabases,
  flushPendingOutbox,
  getCachedPlan,
  getDbConfig,
  getOutbox,
  getSavedToken,
  GymDbConfig,
  saveDbConfig,
  saveOutbox,
  saveToken,
  shortUnitLabel,
  uploadWorkoutSession,
} from "./notion"
import { ActiveWorkoutDraft, LoadedGymPlan, PlanExercise, WeekWorkoutDay } from "./types"
import { WorkoutView } from "./workout_view"

function GymAppRoot() {
  const dismiss = Navigation.useDismiss()

  const [token, setToken] = useState<string | null>(() => getSavedToken())
  const [dbConfig, setDbConfig] = useState<GymDbConfig | null>(() => getDbConfig())
  const [plan, setPlan] = useState<LoadedGymPlan | null>(() => getCachedPlan())
  const [activeDraft, setActiveDraft] = useState<ActiveWorkoutDraft | null>(() => getActiveDraft())
  const [inWorkoutScreen, setInWorkoutScreen] = useState<boolean>(() => Boolean(getActiveDraft()))
  const [outboxCount, setOutboxCount] = useState<number>(() => getOutbox().length)
  const [audioEnabled, setAudioEnabled] = useState<boolean>(() => isAudioFeedbackEnabled())

  const [loadingMsg, setLoadingMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [finishing, setFinishing] = useState<boolean>(false)
  const [showConnectionSheet, setShowConnectionSheet] = useState<boolean>(false)

  // Refresh plan & flush offline outbox quietly in background when already configured
  useEffect(() => {
    if (!token || !dbConfig) return
    let cancelled = false
    ;(async () => {
      try {
        const flushed = await flushPendingOutbox(token, dbConfig, plan)
        if (!cancelled && flushed > 0) {
          setOutboxCount(getOutbox().length)
          Widget.reloadAll()
        }
        const fresh = await fetchGymPlanAndHistory(token, dbConfig)
        if (cancelled) return
        setPlan(fresh)
        setErrorMsg(null)
        const currDraft = getActiveDraft()
        if (currDraft) {
          setActiveDraft(ensureDraftCoversPlan(currDraft, fresh))
        }
      } catch (e: any) {
        if (!cancelled && !plan) {
          setErrorMsg(e?.message || "Notion konnte nicht geladen werden.")
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [token, dbConfig?.planDataSourceId, dbConfig?.logDataSourceId])

  // First-time onboarding / connection setup (only shown until token & DBs are linked!)
  if (!token || !dbConfig || showConnectionSheet) {
    return (
      <SetupConnectionView
        existingToken={token}
        existingConfig={dbConfig}
        canCancel={Boolean(token && dbConfig)}
        onCancel={() => setShowConnectionSheet(false)}
        onCloseApp={() => dismiss()}
        onCompleted={async (newToken, newCfg) => {
          setToken(newToken)
          setDbConfig(newCfg)
          setShowConnectionSheet(false)
          setLoadingMsg("Lade Trainingsplan aus Notion …")
          try {
            const fresh = await fetchGymPlanAndHistory(newToken, newCfg)
            setPlan(fresh)
            setErrorMsg(null)
          } catch (e: any) {
            setErrorMsg(e?.message || String(e))
          } finally {
            setLoadingMsg(null)
          }
        }}
      />
    )
  }

  // Active Workout View (auto-resumes immediately if a draft exists!)
  if (inWorkoutScreen && activeDraft && plan) {
    return (
      <WorkoutView
        initialDraft={activeDraft}
        plan={plan}
        finishing={finishing}
        onMinimizeBack={(latestDraft) => {
          setAudioEnabled(isAudioFeedbackEnabled())
          setActiveDraft(latestDraft)
          setInWorkoutScreen(false)
        }}
        onDiscardWorkout={() => {
          setAudioEnabled(isAudioFeedbackEnabled())
          saveActiveDraft(null)
          setActiveDraft(null)
          setInWorkoutScreen(false)
        }}
        onFinishWorkout={async (finalDraft) => {
          setAudioEnabled(isAudioFeedbackEnabled())
          const allPool: PlanExercise[] =
            plan.allExercises && plan.allExercises.length > 0
              ? plan.allExercises
              : Object.values(plan.exercisesByUnit).flat()
          const poolById = new Map<string, PlanExercise>(allPool.map((e) => [e.id, e]))
          const orderIds = Array.isArray(finalDraft.exerciseOrderIds)
            ? finalDraft.exerciseOrderIds
            : (plan.exercisesByUnit[finalDraft.unit] || []).map((e) => e.id)
          const activeExercises = orderIds
            .map((id) => poolById.get(id))
            .filter((x): x is PlanExercise => Boolean(x))
          const payload = buildUploadFromDraft(finalDraft, activeExercises)

          if (payload.entries.length === 0) {
            const confirmEmpty = await Dialog.confirm({
              title: "Noch kein Satz abgehakt",
              message: "Du hast noch keinen Satz mit ✓ markiert. Workout trotzdem ohne Einträge beenden?",
              confirmLabel: "Beenden",
              cancelLabel: "Weitertrainieren",
            })
            if (!confirmEmpty) return
            saveActiveDraft(null)
            setActiveDraft(null)
            setInWorkoutScreen(false)
            return
          }

          setFinishing(true)
          const namesById: Record<string, string> = {}
          for (const ex of allPool) {
            namesById[ex.id] = ex.name
          }

          try {
            await uploadWorkoutSession(token, dbConfig, payload, namesById)
            saveActiveDraft(null)
            setActiveDraft(null)
            setInWorkoutScreen(false)
            Widget.reloadAll()
            const fresh = await fetchGymPlanAndHistory(token, dbConfig)
            setPlan(fresh)
            await Dialog.alert({
              title: "Workout gespeichert ✓",
              message: `${payload.entries.length} Einträge nach Notion synchronisiert & „Gym ✓“ im Habit-Dashboard abgehakt!`,
            })
          } catch (e: any) {
            // Offline safety net: store finished workout in local outbox so zero data is EVER lost!
            const nextQueue = [...getOutbox(), payload]
            saveOutbox(nextQueue)
            setOutboxCount(nextQueue.length)
            saveActiveDraft(null)
            setActiveDraft(null)
            setInWorkoutScreen(false)
            await Dialog.alert({
              title: "Lokal gesichert (Offline)",
              message: `Gerade keine Verbindung zu Notion (${e?.message || "Netzwerkfehler"}). Dein Workout liegt sicher in der Offline-Warteschlange und wird beim nächsten Öffnen automatisch hochgeladen!`,
            })
          } finally {
            setFinishing(false)
          }
        }}
      />
    )
  }

  // Home / Unit Picker Screen (Zero workout configuration — purely pick & start!)
  const todayJsDay = new Date().getDay() // 1 = Monday, 2 = Tuesday
  const recommendedKeyword = todayJsDay === 1 ? "gym a" : todayJsDay === 2 ? "gym b" : ""

  async function manualSync() {
    if (!token || !dbConfig) return
    setLoadingMsg("Aktualisiere aus Notion …")
    try {
      await flushPendingOutbox(token, dbConfig, plan)
      setOutboxCount(getOutbox().length)
      const fresh = await fetchGymPlanAndHistory(token, dbConfig)
      setPlan(fresh)
      setErrorMsg(null)
    } catch (e: any) {
      setErrorMsg(e?.message || "Sync fehlgeschlagen.")
    } finally {
      setLoadingMsg(null)
    }
  }

  return (
    <NavigationStack>
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}
        background="#F5F6FA"
        navigationTitle="Gym"
        navigationBarTitleDisplayMode="inline"
      >
        <ScrollView>
          <VStack spacing={14} padding={16} alignment="leading">
            {/* Top Bar Actions */}
            <HStack alignment="center">
              <Button buttonStyle="borderless" action={() => void manualSync()}>
                <HStack
                  spacing={5}
                  alignment="center"
                  padding={{ horizontal: 11, vertical: 6 }}
                  background={<Capsule fill="#FFFFFF" />}
                >
                  <Image systemName="arrow.clockwise" font={11} foregroundStyle="#3B63F5" />
                  <Text font={12} fontWeight="semibold" foregroundStyle="#3B63F5">
                    {loadingMsg ? "Lädt …" : "Aus Notion neu laden"}
                  </Text>
                </HStack>
              </Button>

              <Spacer />

              <Button buttonStyle="borderless" action={() => setShowConnectionSheet(true)}>
                <Image
                  systemName="link.circle"
                  font={18}
                  foregroundStyle="#8E95A2"
                  padding={4}
                />
              </Button>

              <Button buttonStyle="borderless" action={() => dismiss()}>
                <Text
                  font={13}
                  fontWeight="semibold"
                  foregroundStyle="#6E7480"
                  padding={{ horizontal: 10, vertical: 5 }}
                >
                  Fertig
                </Text>
              </Button>
            </HStack>

            {/* Offline Outbox Banner */}
            {outboxCount > 0 ? (
              <HStack
                spacing={8}
                alignment="center"
                padding={12}
                frame={{ maxWidth: "infinity" }}
                background={<RoundedRectangle fill="#FDF1D2" cornerRadius={14} />}
              >
                <Image systemName="icloud.and.arrow.up" font={16} foregroundStyle="#D1921B" />
                <Text font={12} fontWeight="medium" foregroundStyle="#7A5208">
                  {`${outboxCount} fertiges Workout wartet auf Upload.`}
                </Text>
                <Spacer />
                <Button buttonStyle="borderless" action={() => void manualSync()}>
                  <Text
                    font={12}
                    fontWeight="bold"
                    foregroundStyle="#D1921B"
                    padding={{ horizontal: 10, vertical: 5 }}
                    background={<Capsule fill="#FFFFFF" />}
                  >
                    Jetzt senden
                  </Text>
                </Button>
              </HStack>
            ) : null}

            {/* Active Draft Resume Banner */}
            {activeDraft ? (
              <Button
                buttonStyle="borderless"
                action={() => {
                  HapticFeedback.mediumImpact()
                  setInWorkoutScreen(true)
                }}
              >
                <HStack
                  spacing={10}
                  alignment="center"
                  padding={16}
                  frame={{ maxWidth: "infinity" }}
                  background={<RoundedRectangle fill="#DEF3E7" cornerRadius={16} />}
                >
                  <VStack alignment="leading" spacing={3}>
                    <Text font={11} fontWeight="bold" foregroundStyle="#2E9A62" kerning={0.5}>
                      LAUFENDES WORKOUT (LOKAL GESPEICHERT)
                    </Text>
                    <Text font={16} fontWeight="bold" foregroundStyle="#175233">
                      {`${activeDraft.unit} fortsetzen`}
                    </Text>
                  </VStack>
                  <Spacer />
                  <Image systemName="arrow.right.circle.fill" font={24} foregroundStyle="#2E9A62" />
                </HStack>
              </Button>
            ) : null}

            {errorMsg ? (
              <HStack
                spacing={8}
                padding={12}
                frame={{ maxWidth: "infinity", alignment: "leading" }}
                background={<RoundedRectangle fill="#FDE8E1" cornerRadius={12} />}
              >
                <Image systemName="exclamationmark.triangle.fill" font={14} foregroundStyle="#E56A43" />
                <Text font={12} foregroundStyle="#9E2F12">
                  {errorMsg}
                </Text>
              </HStack>
            ) : null}

            {/* Dynamic Units & Weekly Overview from Notion */}
            {!plan ? (
              <VStack spacing={8} padding={24} frame={{ maxWidth: "infinity", alignment: "center" }}>
                <Text font={14} foregroundStyle="#6E7480">
                  {loadingMsg || "Lade Trainingsplan aus Notion …"}
                </Text>
              </VStack>
            ) : (
              <VStack spacing={14} alignment="leading">
                <WeekOverviewCard plan={plan} activeDraft={activeDraft} />

                <VStack spacing={12} alignment="leading">
                  <Text font={11} fontWeight="semibold" foregroundStyle="#6E7480" kerning={0.5}>
                    EINHEIT STARTEN
                  </Text>

                {plan.units.map((unit) => {
                  const list = plan.exercisesByUnit[unit] || []
                  const isRecommended =
                    recommendedKeyword.length > 0 && unit.toLowerCase().includes(recommendedKeyword)
                  const previewNames = list
                    .filter((e) => e.type !== "Warm-up")
                    .map((e) => e.name)
                    .join(" · ")

                  return (
                    <Button
                      buttonStyle="borderless"
                      action={async () => {
                        if (activeDraft && activeDraft.unit !== unit) {
                          const replace = await Dialog.confirm({
                            title: "Anderes Workout läuft noch",
                            message: `„${activeDraft.unit}“ ist noch lokal geöffnet. Verwerfen und „${unit}“ neu starten?`,
                            confirmLabel: "Neu starten",
                            cancelLabel: "Abbrechen",
                          })
                          if (!replace) return
                        }
                        HapticFeedback.mediumImpact()
                        const nextDraft =
                          activeDraft && activeDraft.unit === unit
                            ? ensureDraftCoversPlan(activeDraft, plan)
                            : createWorkoutDraft(unit, plan)
                        setActiveDraft(nextDraft)
                        setInWorkoutScreen(true)
                      }}
                    >
                      <VStack
                        spacing={8}
                        alignment="leading"
                        padding={16}
                        frame={{ maxWidth: "infinity", alignment: "leading" }}
                        background={<RoundedRectangle fill="#FFFFFF" cornerRadius={18} />}
                      >
                        <HStack alignment="center">
                          <Text font={17} fontWeight="bold" foregroundStyle="#1F2328">
                            {unit}
                          </Text>
                          <Spacer />
                          {isRecommended ? (
                            <Text
                              font={10}
                              fontWeight="bold"
                              foregroundStyle="#3B63F5"
                              padding={{ horizontal: 9, vertical: 4 }}
                              background={<Capsule fill="#E8EEFF" />}
                            >
                              HEUTE DRAN
                            </Text>
                          ) : null}
                          <Image systemName="play.circle.fill" font={24} foregroundStyle="#4D74FF" />
                        </HStack>

                        <Text font={12} foregroundStyle="#6E7480" lineLimit={3}>
                          {previewNames || `${list.length} Blöcke`}
                        </Text>
                      </VStack>
                    </Button>
                  )
                })}
                </VStack>

                {/* Settings Card: Rest Timer Audio Feedback */}
                <VStack spacing={8} alignment="leading">
                  <Text font={11} fontWeight="semibold" foregroundStyle="#6E7480" kerning={0.5}>
                    EINSTELLUNGEN
                  </Text>

                  <VStack
                    padding={14}
                    frame={{ maxWidth: "infinity", alignment: "leading" }}
                    background={<RoundedRectangle fill="#FFFFFF" cornerRadius={18} />}
                  >
                    <Toggle
                      value={audioEnabled}
                      toggleStyle="switch"
                      onChanged={(next) => {
                        setAudioFeedbackEnabled(next)
                        setAudioEnabled(next)
                        if (next) {
                          void playGymAudioCue("rest_end", true)
                        }
                      }}
                    >
                      <HStack spacing={10} alignment="center">
                        <Image
                          systemName={audioEnabled ? "speaker.wave.2.fill" : "speaker.slash.fill"}
                          font={16}
                          foregroundStyle={audioEnabled ? "#3B63F5" : "#8E95A2"}
                          frame={{ width: 24, alignment: "center" }}
                        />
                        <VStack alignment="leading" spacing={2}>
                          <Text font={14} fontWeight="semibold" foregroundStyle="#1F2328">
                            Audio-Signal nach Satzpause
                          </Text>
                          <Text font={11} foregroundStyle="#6E7480">
                            Ton wenn Pause endet & nächster Satz startet (Musik läuft weiter)
                          </Text>
                        </VStack>
                      </HStack>
                    </Toggle>
                  </VStack>
                </VStack>
              </VStack>
            )}
          </VStack>
        </ScrollView>
      </VStack>
    </NavigationStack>
  )
}

function buildWeekDaysWithFallback(plan: LoadedGymPlan): WeekWorkoutDay[] {
  if (Array.isArray(plan.thisWeekDays) && plan.thisWeekDays.length === 7) {
    return plan.thisWeekDays
  }
  const labels = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]
  const jsDay = new Date().getDay()
  const todayIdx = (jsDay + 6) % 7
  return labels.map((dayLabel, idx) => ({
    dayLabel,
    isToday: idx === todayIdx,
    unitsDone: [],
  }))
}

function WeekOverviewCard({
  plan,
  activeDraft,
}: {
  plan: LoadedGymPlan
  activeDraft: ActiveWorkoutDraft | null
}) {
  const baseDays = buildWeekDaysWithFallback(plan)
  const todayPrefix = new Date().toISOString().slice(0, 10)
  const pendingTodayUnits = getOutbox()
    .filter((item) => item.finishedAtIso.startsWith(todayPrefix))
    .map((item) => shortUnitLabel(item.unit))
    .filter((x) => x.length > 0)

  const days = baseDays.map((d) => {
    if (!d.isToday || pendingTodayUnits.length === 0) return d
    const merged = [...d.unitsDone]
    for (const u of pendingTodayUnits) {
      if (!merged.includes(u)) merged.push(u)
    }
    return { ...d, unitsDone: merged }
  })

  const trainedDays = days.filter((d) => d.unitsDone.length > 0).length
  const activeUnitShort = activeDraft ? shortUnitLabel(activeDraft.unit) : ""

  return (
    <VStack
      spacing={10}
      alignment="leading"
      padding={14}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={<RoundedRectangle fill="#FFFFFF" cornerRadius={18} />}
    >
      <HStack alignment="center">
        <Text font={11} fontWeight="semibold" foregroundStyle="#6E7480" kerning={0.5}>
          DIESE WOCHE
        </Text>
        <Spacer />
        <Text
          font={11}
          fontWeight="bold"
          foregroundStyle={trainedDays > 0 ? "#2E9A62" : "#8E95A2"}
        >
          {trainedDays === 1 ? "1 Trainingstag" : `${trainedDays} Trainingstage`}
        </Text>
      </HStack>

      <HStack spacing={5} alignment="top" frame={{ maxWidth: "infinity" }}>
        {days.map((day) => {
          const showActivePill =
            day.isToday && day.unitsDone.length === 0 && activeUnitShort.length > 0

          return (
            <VStack spacing={5} alignment="center" frame={{ maxWidth: "infinity" }}>
              <Text
                font={11}
                fontWeight={day.isToday ? "bold" : "medium"}
                foregroundStyle={day.isToday ? "#3B63F5" : "#8E95A2"}
              >
                {day.dayLabel}
              </Text>

              {day.unitsDone.length > 0 ? (
                <VStack spacing={3} alignment="center" frame={{ maxWidth: "infinity" }}>
                  {day.unitsDone.map((uLabel) => (
                    <VStack
                      alignment="center"
                      frame={{ maxWidth: "infinity", minHeight: 30 }}
                      background={<RoundedRectangle fill="#DEF3E7" cornerRadius={9} />}
                    >
                      <Text
                        font={10}
                        fontWeight="bold"
                        foregroundStyle="#2E9A62"
                        lineLimit={1}
                        minScaleFactor={0.65}
                        padding={{ horizontal: 3, vertical: 6 }}
                      >
                        {uLabel}
                      </Text>
                    </VStack>
                  ))}
                </VStack>
              ) : showActivePill ? (
                <VStack
                  alignment="center"
                  frame={{ maxWidth: "infinity", minHeight: 30 }}
                  background={<RoundedRectangle fill="#FDF1D2" cornerRadius={9} />}
                >
                  <Text
                    font={10}
                    fontWeight="bold"
                    foregroundStyle="#D1921B"
                    lineLimit={1}
                    minScaleFactor={0.65}
                    padding={{ horizontal: 3, vertical: 6 }}
                  >
                    {activeUnitShort}
                  </Text>
                </VStack>
              ) : (
                <VStack
                  alignment="center"
                  frame={{ maxWidth: "infinity", minHeight: 30 }}
                  background={
                    <RoundedRectangle
                      fill={day.isToday ? "#EEF2FF" : "#F3F5FA"}
                      cornerRadius={9}
                    />
                  }
                >
                  <Text
                    font={12}
                    fontWeight="semibold"
                    foregroundStyle={day.isToday ? "#7B96F8" : "#C4CAD6"}
                    padding={{ vertical: 6 }}
                  >
                    ·
                  </Text>
                </VStack>
              )}
            </VStack>
          )
        })}
      </HStack>
    </VStack>
  )
}

function SetupConnectionView({
  existingToken,
  existingConfig,
  canCancel,
  onCancel,
  onCloseApp,
  onCompleted,
}: {
  existingToken: string | null
  existingConfig: GymDbConfig | null
  canCancel: boolean
  onCancel: () => void
  onCloseApp: () => void
  onCompleted: (token: string, cfg: GymDbConfig) => Promise<void>
}) {
  const [tokenInput, setTokenInput] = useState(existingToken || "")
  const [pageInput, setPageInput] = useState("")
  const [manualPlanId, setManualPlanId] = useState(existingConfig?.planDataSourceId || "")
  const [manualLogId, setManualLogId] = useState(existingConfig?.logDataSourceId || "")
  const [busyMsg, setBusyMsg] = useState<string | null>(null)
  const [errMsg, setErrMsg] = useState<string | null>(null)

  async function runAutoSetup() {
    const cleanToken = tokenInput.trim().replace(/^Bearer\s+/i, "").trim()
    if (!cleanToken || /\s/.test(cleanToken)) {
      setErrMsg("Bitte zuerst deinen Notion-Token (mit Schreibrechten) eingeben.")
      return
    }
    setErrMsg(null)
    setBusyMsg("Prüfe, ob Datenbanken in Notion bereits existieren …")
    try {
      const existing = await findExistingGymDatabases(cleanToken)
      if (existing) {
        saveToken(cleanToken)
        saveDbConfig(existing)
        setBusyMsg(null)
        await onCompleted(cleanToken, existing)
        await Dialog.alert({
          title: "Vorhandene Datenbanken verbunden ✓",
          message: "„Trainingsplan“ & „Satz-Protokoll“ wurden in Notion gefunden und direkt verbunden (nichts doppelt angelegt).",
        })
        return
      }

      setBusyMsg("Keine vorhandenen Gym-Tabellen gefunden – suche Notion-Zielseite …")
      let targetPageId = pageInput.trim() ? extractNotionId(pageInput) : null
      if (!targetPageId) {
        targetPageId = await discoverParentPageId(cleanToken)
      }
      if (!targetPageId) {
        setBusyMsg(null)
        setErrMsg(
          "Konnte keine freigegebene Notion-Seite automatisch finden. Kopiere bitte in Notion den Link einer Seite (die mit deiner Integration geteilt ist) unten ins Feld „Zielseite“."
        )
        return
      }

      saveToken(cleanToken)
      const cfg = await autoCreateAndSeedGymDatabases(cleanToken, targetPageId, (msg) => {
        setBusyMsg(msg)
      })
      setBusyMsg(null)
      await onCompleted(cleanToken, cfg)
    } catch (e: any) {
      setBusyMsg(null)
      setErrMsg(e?.message || String(e))
    }
  }

  async function saveExistingIds() {
    const cleanToken = tokenInput.trim().replace(/^Bearer\s+/i, "").trim()
    const pId = extractNotionId(manualPlanId)
    const lId = extractNotionId(manualLogId)
    if (!cleanToken || !pId || !lId) {
      setErrMsg("Bitte Token sowie beide Data-Source-IDs angeben.")
      return
    }
    saveToken(cleanToken)
    const cfg: GymDbConfig = { planDataSourceId: pId, logDataSourceId: lId }
    saveDbConfig(cfg)
    await onCompleted(cleanToken, cfg)
  }

  return (
    <NavigationStack>
      <ScrollView>
        <VStack
          spacing={14}
          padding={16}
          alignment="leading"
          background="#F5F6FA"
          navigationTitle="Notion-Gym Einrichten"
          navigationBarTitleDisplayMode="inline"
        >
          <VStack
            spacing={10}
            alignment="leading"
            padding={16}
            frame={{ maxWidth: "infinity", alignment: "leading" }}
            background={<RoundedRectangle fill="#FFFFFF" cornerRadius={16} />}
          >
            <Text font={15} fontWeight="bold" foregroundStyle="#1F2328">
              1. Notion-Token & Auto-Setup
            </Text>
            <Text font={12} foregroundStyle="#6E7480">
              Prüft zuerst automatisch, ob „Trainingsplan“ & „Satz-Protokoll“ schon in Notion existieren, und verbindet sie. Nur falls sie noch fehlen, werden sie neu angelegt & vorbefüllt.
            </Text>

            <VStack
              padding={10}
              background={<RoundedRectangle fill="#F3F5FA" cornerRadius={10} />}
            >
              <SecureField
                title="Notion-Token"
                prompt="ntn_... oder secret_... (ohne Bearer)"
                value={tokenInput}
                onChanged={setTokenInput}
              />
            </VStack>

            <VStack
              padding={10}
              background={<RoundedRectangle fill="#F3F5FA" cornerRadius={10} />}
            >
              <TextField
                title="Zielseite (optional)"
                prompt="Optional: Notion-Seitenlink (sonst automatisch neben Habits)"
                value={pageInput}
                onChanged={setPageInput}
              />
            </VStack>

            {errMsg ? (
              <Text font={12} foregroundStyle="#E56A43">
                {errMsg}
              </Text>
            ) : null}

            {busyMsg ? (
              <Text font={12} fontWeight="semibold" foregroundStyle="#3B63F5">
                {busyMsg}
              </Text>
            ) : null}

            <Button
              buttonStyle="borderless"
              action={() => {
                if (!busyMsg) void runAutoSetup()
              }}
            >
              <HStack
                spacing={6}
                alignment="center"
                padding={{ vertical: 13 }}
                frame={{ maxWidth: "infinity" }}
                background={<RoundedRectangle fill="#4D74FF" cornerRadius={12} />}
              >
                <Spacer />
                <Image systemName="wand.and.stars" font={14} foregroundStyle="#FFFFFF" />
                <Text font={14} fontWeight="bold" foregroundStyle="#FFFFFF">
                  {busyMsg ? "Prüfe / richte ein …" : "Mit Notion verbinden (erkennt vorhandene DBs)"}
                </Text>
                <Spacer />
              </HStack>
            </Button>
          </VStack>

          {/* Optional: Connect already created DBs */}
          <VStack
            spacing={8}
            alignment="leading"
            padding={16}
            frame={{ maxWidth: "infinity", alignment: "leading" }}
            background={<RoundedRectangle fill="#FFFFFF" cornerRadius={16} />}
          >
            <Text font={13} fontWeight="bold" foregroundStyle="#6E7480">
              Bereits angelegte Data-Source-IDs verbinden (optional)
            </Text>
            <VStack padding={9} background={<RoundedRectangle fill="#F3F5FA" cornerRadius={8} />}>
              <TextField
                title="Plan ID"
                prompt="Trainingsplan data_source_id"
                value={manualPlanId}
                onChanged={setManualPlanId}
              />
            </VStack>
            <VStack padding={9} background={<RoundedRectangle fill="#F3F5FA" cornerRadius={8} />}>
              <TextField
                title="Log ID"
                prompt="Satz-Protokoll data_source_id"
                value={manualLogId}
                onChanged={setManualLogId}
              />
            </VStack>
            <Button buttonStyle="borderless" action={() => void saveExistingIds()}>
              <Text font={13} fontWeight="semibold" foregroundStyle="#3B63F5" padding={{ vertical: 4 }}>
                Bestehende IDs speichern
              </Text>
            </Button>
          </VStack>

          <HStack>
            {canCancel ? (
              <Button buttonStyle="borderless" action={onCancel}>
                <Text font={14} fontWeight="medium" foregroundStyle="#6E7480">
                  Abbrechen
                </Text>
              </Button>
            ) : null}
            <Spacer />
            <Button buttonStyle="borderless" action={onCloseApp}>
              <Text font={14} fontWeight="medium" foregroundStyle="#6E7480">
                Schließen
              </Text>
            </Button>
          </HStack>
        </VStack>
      </ScrollView>
    </NavigationStack>
  )
}

async function main() {
  try {
    await Navigation.present({
      element: <GymAppRoot />,
      modalPresentationStyle: "overFullScreen",
    })
  } catch (e) {
    console.error(e)
    await console.present()
  } finally {
    Device.setWakeLockEnabled(false)
  }
  Script.exit()
}

void main()
