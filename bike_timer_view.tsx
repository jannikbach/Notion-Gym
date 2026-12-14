import {
  Button,
  Capsule,
  HStack,
  Image,
  NavigationStack,
  RoundedRectangle,
  Spacer,
  Text,
  TextField,
  useEffect,
  useKeyboardVisible,
  useState,
  VStack,
  ZStack,
} from "scripting"
import { playGymAudioCue } from "./audio"
import { formatClockSec } from "./draft"
import { ActiveBikeTimerState, BikePhaseKind } from "./types"

type HexColor = `#${string}`

interface PhasePalette {
  screenBg: HexColor
  cardBg: HexColor
  accent: HexColor
  trackBg: HexColor
  badgeBg: HexColor
  titleFg: HexColor
}

const PHASE_PALETTES: Record<BikePhaseKind, PhasePalette> = {
  warmup: {
    screenBg: "#EEF3FF",
    cardBg: "#FFFFFF",
    accent: "#3B63F5",
    trackBg: "#C9D7FF",
    badgeBg: "#E2EAFF",
    titleFg: "#1F3680",
  },
  high: {
    screenBg: "#FDE8E1",
    cardBg: "#FFFFFF",
    accent: "#E04F2E",
    trackBg: "#FAC8B9",
    badgeBg: "#FCDAD0",
    titleFg: "#7A220F",
  },
  low: {
    screenBg: "#DFF5E8",
    cardBg: "#FFFFFF",
    accent: "#258C56",
    trackBg: "#B6E4C9",
    badgeBg: "#D0EFE0",
    titleFg: "#175233",
  },
  cooldown: {
    screenBg: "#ECEFF7",
    cardBg: "#FFFFFF",
    accent: "#556075",
    trackBg: "#CFD6E6",
    badgeBg: "#E2E6F2",
    titleFg: "#2C3340",
  },
  zone2: {
    screenBg: "#E0F5EC",
    cardBg: "#FFFFFF",
    accent: "#268C64",
    trackBg: "#B7E4D1",
    badgeBg: "#D1EFE2",
    titleFg: "#164F39",
  },
}

function dismissKeyboard(): void {
  try {
    Keyboard.hide()
  } catch {
    // ignore
  }
}

export function BikeTimerView({
  timerState,
  previousLevelHint,
  levelText,
  audioEnabled,
  onToggleAudio,
  onChangeLevel,
  onUpdateTimer,
  onCompleteCardio,
  onClose,
}: {
  timerState: ActiveBikeTimerState
  previousLevelHint: string | null
  levelText: string
  audioEnabled: boolean
  onToggleAudio: () => void
  onChangeLevel: (val: string) => void
  onUpdateTimer: (next: ActiveBikeTimerState | null) => void
  onCompleteCardio: (totalElapsedSec: number) => void
  onClose: () => void
}) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [lastCueKey, setLastCueKey] = useState("")
  const keyboardVisible = useKeyboardVisible()

  // Keep iPhone screen awake while Bike Timer screen is open and running
  useEffect(() => {
    Device.setWakeLockEnabled(true)
    return () => {
      Device.setWakeLockEnabled(false)
    }
  }, [])

  // High-resolution tick loop (250ms) driven by wall-clock timestamps
  useEffect(() => {
    if (!timerState.running) return
    const id = setInterval(() => {
      setNowMs(Date.now())
    }, 250)
    return () => {
      clearInterval(id)
    }
  }, [timerState.running, timerState.currentIndex, timerState.segmentEndAtMs])

  const segments = timerState.segments
  const idx = Math.min(segments.length - 1, Math.max(0, timerState.currentIndex))
  const currentSeg = segments[idx]
  const nextSeg = idx + 1 < segments.length ? segments[idx + 1] : null

  const rawRemainingSec =
    timerState.running && timerState.segmentEndAtMs != null
      ? (timerState.segmentEndAtMs - nowMs) / 1000
      : timerState.remainingSecWhenPaused

  const displayRemainingSec = Math.max(0, Math.ceil(rawRemainingSec))

  // Advance across phase transitions & fire vibration cues
  useEffect(() => {
    if (!timerState.running || timerState.segmentEndAtMs == null) return

    // 3 - 2 - 1 countdown vibration before phase change
    if (displayRemainingSec >= 1 && displayRemainingSec <= 3) {
      const cueKey = `${idx}:${displayRemainingSec}`
      if (cueKey !== lastCueKey) {
        setLastCueKey(cueKey)
        HapticFeedback.lightImpact()
      }
    }

    if (nowMs >= timerState.segmentEndAtMs) {
      let nextIdx = idx + 1
      let cursorEndMs = timerState.segmentEndAtMs

      while (nextIdx < segments.length && nowMs >= cursorEndMs + segments[nextIdx].durationSec * 1000) {
        cursorEndMs += segments[nextIdx].durationSec * 1000
        nextIdx++
      }

      if (nextIdx >= segments.length) {
        HapticFeedback.notificationSuccess()
        if (audioEnabled) {
          void playGymAudioCue("rest_end")
        }
        const totalSec = segments.reduce((acc, s) => acc + s.durationSec, 0)
        onCompleteCardio(totalSec)
        return
      }

      HapticFeedback.heavyImpact()
      if (audioEnabled) {
        void playGymAudioCue("phase_change")
      }
      const newEndMs = cursorEndMs + segments[nextIdx].durationSec * 1000
      onUpdateTimer({
        ...timerState,
        currentIndex: nextIdx,
        running: true,
        segmentEndAtMs: newEndMs,
        remainingSecWhenPaused: Math.max(1, Math.ceil((newEndMs - nowMs) / 1000)),
      })
    }
  }, [nowMs, timerState.running, timerState.segmentEndAtMs])

  const pal = PHASE_PALETTES[currentSeg.kind]
  const segDur = Math.max(1, currentSeg.durationSec)
  const segElapsed = Math.max(0, Math.min(segDur, segDur - Math.max(0, rawRemainingSec)))
  const segProgress = segElapsed / segDur
  const barWidth = Math.max(240, (Device.screen?.width ?? 375) - 68)
  const fillW = Math.round(barWidth * segProgress)

  let futureSec = 0
  for (let i = idx + 1; i < segments.length; i++) {
    futureSec += segments[i].durationSec
  }
  const totalRemainingSec = displayRemainingSec + futureSec
  const totalWorkoutSec = segments.reduce((acc, s) => acc + s.durationSec, 0)

  function toggleRun() {
    HapticFeedback.mediumImpact()
    if (timerState.running) {
      onUpdateTimer({
        ...timerState,
        running: false,
        segmentEndAtMs: null,
        remainingSecWhenPaused: Math.max(1, displayRemainingSec),
      })
    } else {
      const rem = Math.max(1, timerState.remainingSecWhenPaused)
      onUpdateTimer({
        ...timerState,
        running: true,
        segmentEndAtMs: Date.now() + rem * 1000,
      })
    }
  }

  function adjustSeconds(deltaSec: number) {
    HapticFeedback.selection()
    if (timerState.running && timerState.segmentEndAtMs != null) {
      const nextEnd = Math.max(Date.now() + 1000, timerState.segmentEndAtMs + deltaSec * 1000)
      onUpdateTimer({
        ...timerState,
        segmentEndAtMs: nextEnd,
      })
    } else {
      onUpdateTimer({
        ...timerState,
        remainingSecWhenPaused: Math.max(5, timerState.remainingSecWhenPaused + deltaSec),
      })
    }
  }

  function jumpSegment(deltaIdx: number) {
    const targetIdx = idx + deltaIdx
    if (targetIdx < 0 || targetIdx >= segments.length) return
    HapticFeedback.mediumImpact()
    const dur = segments[targetIdx].durationSec
    onUpdateTimer({
      ...timerState,
      currentIndex: targetIdx,
      segmentEndAtMs: timerState.running ? Date.now() + dur * 1000 : null,
      remainingSecWhenPaused: dur,
    })
  }

  return (
    <NavigationStack>
      <VStack
        spacing={14}
        padding={{ top: 16, bottom: 20, leading: 18, trailing: 18 }}
        frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}
        background={pal.screenBg}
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
        {/* Top Bar */}
        <HStack alignment="center" spacing={8}>
          <Button
            buttonStyle="borderless"
            action={() => {
              dismissKeyboard()
              HapticFeedback.selection()
              onClose()
            }}
          >
            <HStack
              spacing={5}
              alignment="center"
              padding={{ horizontal: 12, vertical: 7 }}
              background={<Capsule fill="#FFFFFF" />}
            >
              <Image systemName="chevron.down" font={12} foregroundStyle="#1F2328" />
              <Text font={13} fontWeight="semibold" foregroundStyle="#1F2328">
                Zurück
              </Text>
            </HStack>
          </Button>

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
                padding={{ horizontal: 12, vertical: 6 }}
                background={<Capsule fill="#3B63F5" />}
              >
                <Image systemName="return" font={11} foregroundStyle="#FFFFFF" />
                <Text font={12} fontWeight="bold" foregroundStyle="#FFFFFF">
                  Fertig
                </Text>
              </HStack>
            </Button>
          ) : (
            <HStack spacing={8} alignment="center">
              <Text
                font={12}
                fontWeight="semibold"
                foregroundStyle={pal.titleFg}
                monospacedDigit
                padding={{ horizontal: 12, vertical: 6 }}
                background={<Capsule fill={pal.badgeBg} />}
              >
                {`Rest ${formatClockSec(totalRemainingSec)}`}
              </Text>
              <Button buttonStyle="borderless" action={onToggleAudio}>
                <Image
                  systemName={audioEnabled ? "speaker.wave.2.fill" : "speaker.slash.fill"}
                  font={13}
                  foregroundStyle={audioEnabled ? pal.accent : "#9AA3B2"}
                  frame={{ width: 30, height: 30, alignment: "center" }}
                  background={<Capsule fill="#FFFFFF" />}
                />
              </Button>
            </HStack>
          )}
        </HStack>

      <Spacer />

      {/* Main Color-Coded Phase Card */}
      <VStack
        spacing={12}
        alignment="center"
        padding={{ horizontal: 16, vertical: 24 }}
        frame={{ maxWidth: "infinity" }}
        background={<RoundedRectangle fill={pal.cardBg} cornerRadius={22} />}
      >
        {currentSeg.round != null && currentSeg.totalRounds != null ? (
          <Text
            font={13}
            fontWeight="bold"
            foregroundStyle={pal.accent}
            kerning={0.8}
            padding={{ horizontal: 12, vertical: 5 }}
            background={<Capsule fill={pal.badgeBg} />}
          >
            {`RUNDE ${currentSeg.round} / ${currentSeg.totalRounds}`}
          </Text>
        ) : (
          <Text
            font={12}
            fontWeight="bold"
            foregroundStyle={pal.accent}
            kerning={0.8}
            padding={{ horizontal: 12, vertical: 5 }}
            background={<Capsule fill={pal.badgeBg} />}
          >
            {`PHASE ${idx + 1} / ${segments.length}`}
          </Text>
        )}

        <Text
          font={24}
          fontWeight="bold"
          foregroundStyle={pal.titleFg}
          lineLimit={1}
          minScaleFactor={0.75}
        >
          {currentSeg.label}
        </Text>

        <Text
          font={68}
          fontWeight="bold"
          foregroundStyle={pal.accent}
          monospacedDigit
          lineLimit={1}
        >
          {formatClockSec(displayRemainingSec)}
        </Text>

        <ZStack alignment="leading" frame={{ width: barWidth, height: 10 }}>
          <Capsule fill={pal.trackBg} frame={{ width: barWidth, height: 10 }} />
          {fillW > 0 ? (
            <Capsule fill={pal.accent} frame={{ width: Math.max(10, fillW), height: 10 }} />
          ) : null}
        </ZStack>

        <Text
          font={14}
          fontWeight="medium"
          foregroundStyle="#4B5563"
          multilineTextAlignment="center"
          lineLimit={2}
        >
          {currentSeg.subtitle}
        </Text>

        <HStack
          spacing={6}
          alignment="center"
          padding={{ horizontal: 12, vertical: 7 }}
          background={<RoundedRectangle fill="#F6F7FB" cornerRadius={10} />}
        >
          <Text font={12} foregroundStyle="#6E7480">
            {nextSeg
              ? `Danach: ${formatClockSec(nextSeg.durationSec)} ${nextSeg.label}`
              : "Letzte Phase – fast geschafft!"}
          </Text>
        </HStack>
      </VStack>

      {/* Resistance / Stufe Field with "Letztes Mal" Hint */}
      <HStack
        spacing={10}
        alignment="center"
        padding={{ horizontal: 14, vertical: 10 }}
        frame={{ maxWidth: "infinity" }}
        background={<RoundedRectangle fill="#FFFFFF" cornerRadius={14} />}
      >
        <VStack alignment="leading" spacing={2}>
          <Text font={12} fontWeight="semibold" foregroundStyle="#1F2328">
            Widerstand / Stufe
          </Text>
          <Text font={11} foregroundStyle="#6E7480">
            {previousLevelHint ? `Letztes Mal: ${previousLevelHint}` : "Optional für nächstes Mal merken"}
          </Text>
        </VStack>
        <Spacer />
        <HStack
          padding={{ horizontal: 10, vertical: 6 }}
          frame={{ width: 90 }}
          background={<RoundedRectangle fill="#F3F5FA" cornerRadius={8} />}
        >
          <TextField
            title="Stufe"
            prompt="z.B. 14"
            value={levelText}
            onChanged={onChangeLevel}
            keyboardType="decimalPad"
            submitLabel="done"
            onSubmit={dismissKeyboard}
          />
        </HStack>
      </HStack>

      {/* Transport Controls */}
      <HStack spacing={10} alignment="center">
        <Button buttonStyle="borderless" action={() => jumpSegment(-1)}>
          <HStack
            frame={{ width: 48, height: 50 }}
            background={<RoundedRectangle fill="#FFFFFF" cornerRadius={14} />}
          >
            <Image
              systemName="backward.end.fill"
              font={16}
              foregroundStyle={idx > 0 ? "#1F2328" : "#C2C8D4"}
              frame={{ width: 48, height: 50, alignment: "center" }}
            />
          </HStack>
        </Button>

        <Button buttonStyle="borderless" action={() => adjustSeconds(-10)}>
          <Text
            font={13}
            fontWeight="semibold"
            foregroundStyle="#1F2328"
            frame={{ width: 52, height: 50, alignment: "center" }}
            background={<RoundedRectangle fill="#FFFFFF" cornerRadius={14} />}
          >
            −10s
          </Text>
        </Button>

        <Button buttonStyle="borderless" action={toggleRun}>
          <HStack
            spacing={6}
            alignment="center"
            frame={{ maxWidth: "infinity", height: 50 }}
            background={<RoundedRectangle fill={pal.accent} cornerRadius={14} />}
          >
            <Spacer />
            <Image
              systemName={timerState.running ? "pause.fill" : "play.fill"}
              font={16}
              foregroundStyle="#FFFFFF"
            />
            <Text font={15} fontWeight="bold" foregroundStyle="#FFFFFF">
              {timerState.running ? "Pause" : "Start"}
            </Text>
            <Spacer />
          </HStack>
        </Button>

        <Button buttonStyle="borderless" action={() => adjustSeconds(10)}>
          <Text
            font={13}
            fontWeight="semibold"
            foregroundStyle="#1F2328"
            frame={{ width: 52, height: 50, alignment: "center" }}
            background={<RoundedRectangle fill="#FFFFFF" cornerRadius={14} />}
          >
            +10s
          </Text>
        </Button>

        <Button buttonStyle="borderless" action={() => jumpSegment(1)}>
          <HStack
            frame={{ width: 48, height: 50 }}
            background={<RoundedRectangle fill="#FFFFFF" cornerRadius={14} />}
          >
            <Image
              systemName="forward.end.fill"
              font={16}
              foregroundStyle={idx + 1 < segments.length ? "#1F2328" : "#C2C8D4"}
              frame={{ width: 48, height: 50, alignment: "center" }}
            />
          </HStack>
        </Button>
      </HStack>

      {/* Complete Button */}
      <Button
        buttonStyle="borderless"
        action={() => {
          HapticFeedback.notificationSuccess()
          onCompleteCardio(totalWorkoutSec)
        }}
      >
        <HStack
          spacing={6}
          alignment="center"
          padding={{ vertical: 13 }}
          frame={{ maxWidth: "infinity" }}
          background={<RoundedRectangle fill="#DEF3E7" cornerRadius={14} />}
        >
          <Spacer />
          <Image systemName="checkmark.circle.fill" font={15} foregroundStyle="#2E9A62" />
          <Text font={14} fontWeight="bold" foregroundStyle="#2E9A62">
            Rad-Einheit als erledigt abhaken
          </Text>
          <Spacer />
        </HStack>
      </Button>

      <Spacer />
      </VStack>
    </NavigationStack>
  )
}
