import { Path } from "scripting"

export const AUDIO_FEEDBACK_KEY = "notion.gym-tracker.audio-feedback.v1"

export type GymAudioCueKind = "rest_end" | "phase_change"

const SAMPLE_RATE = 44100
let activePlayer: AVPlayer | null = null
let cleanupTimer: ReturnType<typeof setTimeout> | null = null

export function isAudioFeedbackEnabled(): boolean {
  const saved = Storage.get<boolean>(AUDIO_FEEDBACK_KEY)
  return typeof saved === "boolean" ? saved : true
}

export function setAudioFeedbackEnabled(enabled: boolean): void {
  Storage.set(AUDIO_FEEDBACK_KEY, enabled)
}

interface ToneNote {
  freqHz: number
  startSec: number
  durationSec: number
  gain: number
}

function buildWavBytes(notes: ToneNote[], totalDurationSec: number): Uint8Array {
  const numSamples = Math.max(1, Math.floor(SAMPLE_RATE * totalDurationSec))
  const pcmDataBytes = numSamples * 2
  const buffer = new ArrayBuffer(44 + pcmDataBytes)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i))
    }
  }

  // Standard 44-byte RIFF/WAVE PCM header (mono, 16-bit, 44.1 kHz)
  writeAscii(0, "RIFF")
  view.setUint32(4, 36 + pcmDataBytes, true)
  writeAscii(8, "WAVE")
  writeAscii(12, "fmt ")
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // format = 1 (PCM)
  view.setUint16(22, 1, true) // channels = 1 (mono)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, "data")
  view.setUint32(40, pcmDataBytes, true)

  const attackSec = 0.008
  for (let i = 0; i < numSamples; i++) {
    const t = i / SAMPLE_RATE
    let sample = 0

    for (const n of notes) {
      const localT = t - n.startSec
      if (localT < 0 || localT > n.durationSec) continue

      const attack = localT < attackSec ? localT / attackSec : 1
      const releaseLeft = n.durationSec - localT
      const release = releaseLeft < 0.015 ? releaseLeft / 0.015 : 1
      const decay = Math.exp(-localT * 5.2)
      const env = attack * release * decay * n.gain

      // Fundamental + gentle octave overtone for a clear, bell-like chime on phone & AirPods
      const fundamental = Math.sin(2 * Math.PI * n.freqHz * localT)
      const overtone = 0.25 * Math.sin(2 * Math.PI * (n.freqHz * 2) * localT)
      sample += env * (fundamental + overtone)
    }

    const clamped = Math.max(-0.95, Math.min(0.95, sample))
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true)
  }

  return new Uint8Array(buffer)
}

function ensureCueFile(kind: GymAudioCueKind): string {
  const fileName = kind === "rest_end" ? "gym-cue-rest-v1.wav" : "gym-cue-phase-v1.wav"
  const filePath = Path.join(FileManager.temporaryDirectory, fileName)

  if (!FileManager.existsSync(filePath)) {
    const bytes =
      kind === "rest_end"
        ? buildWavBytes(
            [
              // Ascending C5 -> E5 -> G5 "break over, start next set!" chime
              { freqHz: 523.25, startSec: 0.0, durationSec: 0.16, gain: 0.55 },
              { freqHz: 659.25, startSec: 0.13, durationSec: 0.16, gain: 0.6 },
              { freqHz: 783.99, startSec: 0.26, durationSec: 0.34, gain: 0.7 },
            ],
            0.64
          )
        : buildWavBytes(
            [
              // Crisp two-tone E5 -> A5 phase transition chime
              { freqHz: 659.25, startSec: 0.0, durationSec: 0.14, gain: 0.55 },
              { freqHz: 880.0, startSec: 0.13, durationSec: 0.25, gain: 0.68 },
            ],
            0.42
          )
    FileManager.writeAsBytesSync(filePath, bytes)
  }

  return filePath
}

function disposeActivePlayer(deactivateSession: boolean): void {
  if (cleanupTimer != null) {
    clearTimeout(cleanupTimer)
    cleanupTimer = null
  }
  if (activePlayer) {
    try {
      activePlayer.stop()
      activePlayer.dispose()
    } catch {
      // ignore
    }
    activePlayer = null
  }
  if (deactivateSession) {
    void SharedAudioSession.setActive(false, ["notifyOthersOnDeactivation"]).catch(() => {})
  }
}

export async function playGymAudioCue(kind: GymAudioCueKind, forceEvenIfDisabled = false): Promise<void> {
  if (!forceEvenIfDisabled && !isAudioFeedbackEnabled()) {
    return
  }

  try {
    const filePath = ensureCueFile(kind)
    disposeActivePlayer(false)

    // Mix + briefly duck background music (Spotify / Apple Music) without pausing it
    await SharedAudioSession.setCategory("playback", ["mixWithOthers", "duckOthers"])
    await SharedAudioSession.setActive(true)

    const player = new AVPlayer()
    activePlayer = player
    player.volume = 1.0

    let started = false
    const startOnce = () => {
      if (started || activePlayer !== player) return
      started = true
      player.play()
    }

    player.onReadyToPlay = () => {
      startOnce()
    }

    player.onEnded = () => {
      if (activePlayer === player) {
        disposeActivePlayer(true)
      }
    }

    player.onError = () => {
      if (activePlayer === player) {
        disposeActivePlayer(true)
      }
    }

    if (player.setSource(filePath)) {
      startOnce()
      cleanupTimer = setTimeout(() => {
        if (activePlayer === player) {
          disposeActivePlayer(true)
        }
      }, 2000)
    } else {
      disposeActivePlayer(true)
    }
  } catch {
    disposeActivePlayer(true)
  }
}
