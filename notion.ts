import { fetch } from "scripting"
import {
  ExerciseType,
  LoadedGymPlan,
  LoggedSetEntry,
  PendingWorkoutUpload,
  PlanExercise,
  PreviousSessionSummary,
  WeekWorkoutDay,
} from "./types"

export const TOKEN_KEY = "notion.gym-tracker.token.v1"
export const CONFIG_KEY = "notion.gym-tracker.db-config.v1"
export const PLAN_CACHE_KEY = "notion.gym-tracker.plan-cache.v1"
export const OUTBOX_KEY = "notion.gym-tracker.outbox.v1"

// Existing Habit-Tracker IDs so finishing a Gym workout auto-checks "Gym ✓"!
export const HABITS_DATA_SOURCE_ID = "42eb04c0-d637-8139-992a-000bb06d8c4b"
export const HABIT_LOG_DATA_SOURCE_ID = "42eb04c0-d637-8139-b1c6-000bdd4dc75e"

const ZONE = "Europe/Berlin"
const DAY_MS = 86400000
const WEEK_DAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const

const fullDateFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

function berlinDateKey(date: Date): number {
  const parts = Object.fromEntries(fullDateFmt.formatToParts(date).map((x) => [x.type, x.value]))
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day)
}

function isoDateFromUtc(dayUtc: number): string {
  return new Date(dayUtc).toISOString().slice(0, 10)
}

/**
 * Resolves the effective calendar day (`Date.UTC(y, m, d)` in `Europe/Berlin`), sort timestamp,
 * and `DD.MM.` display label for any Notion row (`Datum` takes priority; `created_time` only when `Datum` is empty).
 */
export function resolveEntryDate(r: any): {
  dayUtc: number
  sortTs: number
  dateLabel: string
  isoDay: string
} | null {
  const createdTs = r?.created_time ? new Date(r.created_time).getTime() : NaN
  const rawDatum =
    typeof r?.properties?.Datum?.date?.start === "string"
      ? r.properties.Datum.date.start.trim()
      : ""

  if (rawDatum) {
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDatum)
    if (dateOnly) {
      const dayUtc = Date.UTC(+dateOnly[1], +dateOnly[2] - 1, +dateOnly[3])
      const sameCreatedDay =
        Number.isFinite(createdTs) && berlinDateKey(new Date(createdTs)) === dayUtc
      return {
        dayUtc,
        sortTs: sameCreatedDay ? createdTs : dayUtc + 12 * 3600 * 1000,
        dateLabel: `${dateOnly[3]}.${dateOnly[2]}.`,
        isoDay: rawDatum,
      }
    }
    const parsedDatum = new Date(rawDatum)
    if (!Number.isNaN(parsedDatum.getTime())) {
      const dayUtc = berlinDateKey(parsedDatum)
      return {
        dayUtc,
        sortTs: parsedDatum.getTime(),
        dateLabel: dateFmt.format(parsedDatum),
        isoDay: isoDateFromUtc(dayUtc),
      }
    }
  }

  if (Number.isFinite(createdTs)) {
    const createdDt = new Date(createdTs)
    const dayUtc = berlinDateKey(createdDt)
    return {
      dayUtc,
      sortTs: createdTs,
      dateLabel: dateFmt.format(createdDt),
      isoDay: isoDateFromUtc(dayUtc),
    }
  }

  return null
}

export function shortUnitLabel(unit: string): string {
  return unit.replace(/\s*\([^)]*\)\s*$/g, "").trim() || unit
}

const dateFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: ZONE,
  day: "2-digit",
  month: "2-digit",
})

export interface GymDbConfig {
  planDataSourceId: string
  logDataSourceId: string
}

export function getSavedToken(): string | null {
  return Keychain.get(TOKEN_KEY)
}

export function saveToken(token: string): boolean {
  return Keychain.set(TOKEN_KEY, token)
}

export function getDbConfig(): GymDbConfig | null {
  const cfg = Storage.get<GymDbConfig>(CONFIG_KEY)
  if (!cfg?.planDataSourceId || !cfg?.logDataSourceId) return null
  return cfg
}

export function saveDbConfig(cfg: GymDbConfig): void {
  Storage.set(CONFIG_KEY, cfg)
}

export function getCachedPlan(): LoadedGymPlan | null {
  return Storage.get<LoadedGymPlan>(PLAN_CACHE_KEY)
}

export function getOutbox(): PendingWorkoutUpload[] {
  return Storage.get<PendingWorkoutUpload[]>(OUTBOX_KEY) || []
}

export function saveOutbox(items: PendingWorkoutUpload[]): void {
  if (items.length === 0) {
    Storage.remove(OUTBOX_KEY)
  } else {
    Storage.set(OUTBOX_KEY, items)
  }
}

export function extractNotionId(input: string): string | null {
  const cleaned = input.trim()
  const dashed = cleaned.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  if (dashed) return dashed[0].toLowerCase()
  const raw32 = cleaned.match(/[0-9a-f]{32}/i)
  if (raw32) {
    const h = raw32[0].toLowerCase()
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  }
  return null
}

async function notionReq(
  token: string,
  path: string,
  method: "GET" | "POST" | "PATCH",
  body?: Record<string, any>
): Promise<any> {
  const res = await fetch(`https://api.notion.com/v1${path}`, {
    method,
    timeout: 15,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": "2025-09-03",
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  let data: any = null
  try {
    data = await res.json()
  } catch {
    // Checked below
  }

  if (res.status === 401) {
    throw new Error("Notion-Token ungültig (401).")
  }
  if (res.status === 403 || res.status === 404) {
    const detail = data?.message ? ` (${data.message})` : ""
    throw new Error(`Kein Zugriff / fehlende Berechtigung in Notion${detail}.`)
  }
  if (res.status === 429) {
    throw new Error("Zu viele Notion-Anfragen (429) – bitte kurz warten.")
  }
  if (!res.ok || !data) {
    throw new Error(data?.message || `Notion-Fehler (HTTP ${res.status}).`)
  }
  return data
}

async function queryPage(
  token: string,
  dataSourceId: string,
  body: Record<string, any>,
  cursor?: string | null
): Promise<{ results: any[]; nextCursor: string | null }> {
  const data = await notionReq(token, `/data_sources/${dataSourceId}/query`, "POST", {
    page_size: 100,
    ...body,
    ...(cursor ? { start_cursor: cursor } : {}),
  })
  return {
    results: Array.isArray(data.results) ? data.results : [],
    nextCursor: data.has_more && data.next_cursor && data.next_cursor !== cursor ? data.next_cursor : null,
  }
}

async function queryAll(token: string, dataSourceId: string, body: Record<string, any>, maxPages = 3): Promise<any[]> {
  const results: any[] = []
  let cursor: string | null = null
  let pageCount = 0

  do {
    const page = await queryPage(token, dataSourceId, body, cursor)
    results.push(...page.results)
    cursor = page.nextCursor
    pageCount++
  } while (cursor && pageCount < maxPages)

  return results
}

export async function findExistingGymDatabases(token: string): Promise<GymDbConfig | null> {
  try {
    const search = await notionReq(token, "/search", "POST", {
      filter: { property: "object", value: "data_source" },
      sort: { direction: "descending", timestamp: "last_edited_time" },
      page_size: 50,
    })

    const activeSources = (search?.results || []).filter(
      (item: any) => item && !item.archived && !item.in_trash
    )

    const getTitle = (item: any): string =>
      (item?.title || [])
        .map((t: any) => t?.plain_text || "")
        .join("")
        .trim()
        .toLowerCase()

    const planCandidates = activeSources.filter((item: any) => {
      const title = getTitle(item)
      const props = item?.properties || {}
      return (
        title.includes("trainingsplan") ||
        Boolean(props.Einheit && props.Pause_Sek && props.Runden)
      )
    })

    const logCandidates = activeSources.filter((item: any) => {
      const title = getTitle(item)
      const props = item?.properties || {}
      return (
        title.includes("satz-protokoll") ||
        Boolean(props.Satz_Nr && props.Gewicht_kg && props.Uebung)
      )
    })

    if (planCandidates.length === 0 || logCandidates.length === 0) {
      return null
    }

    // Prefer a pair where Satz-Protokoll's Uebung relation explicitly targets Trainingsplan
    for (const plan of planCandidates) {
      const linkedLog = logCandidates.find(
        (log: any) => log?.properties?.Uebung?.relation?.data_source_id === plan.id
      )
      if (linkedLog) {
        return {
          planDataSourceId: plan.id,
          logDataSourceId: linkedLog.id,
        }
      }
    }

    return {
      planDataSourceId: planCandidates[0].id,
      logDataSourceId: logCandidates[0].id,
    }
  } catch {
    return null
  }
}

export async function discoverParentPageId(token: string): Promise<string | null> {
  try {
    const ds = await notionReq(token, `/data_sources/${HABITS_DATA_SOURCE_ID}`, "GET")
    const dbId = ds?.parent?.database_id || ds?.database_parent?.database_id
    if (ds?.parent?.page_id) return ds.parent.page_id
    if (dbId) {
      const db = await notionReq(token, `/databases/${dbId}`, "GET")
      if (db?.parent?.page_id) return db.parent.page_id
    }
  } catch {
    // Fallback to search below
  }

  try {
    const search = await notionReq(token, "/search", "POST", {
      filter: { property: "object", value: "page" },
      page_size: 20,
    })
    for (const item of search?.results || []) {
      if (item?.parent?.type === "workspace" || item?.parent?.type === "page_id") {
        return item.id
      }
    }
  } catch {
    // Ignore
  }

  return null
}

interface SeedRow {
  name: string
  unit: string
  order: number
  type: ExerciseType
  sets?: number
  min?: number
  max?: number
  rest?: number
  back2Wk?: boolean
  warmup?: number
  rounds?: number
  high?: number
  low?: number
  cooldown?: number
  hint?: string
}

// Variante A: 1 schlanke Zeile pro Übung (keine Wochen-Duplikate!).
// Bei neuer Woche in Notion einfach Runden / High_Sek / Saetze direkt in der Zeile anpassen.
const INITIAL_TRAINING_PLAN_ROWS: SeedRow[] = [
  // === MONTAG: GYM A ===
  {
    name: "Warm-up: 5 Min. Rad + Mobility",
    unit: "Gym A (Mo)",
    order: 1,
    type: "Warm-up",
    warmup: 300,
    hint: "5 Min. locker Rad + 2× (10 Glute Bridges, 6 Bird-Dog/Seite, Hüftkreisen). Tipp: Glas Wasser + Prise Salz.",
  },
  {
    name: "Bulgarian Split Squats (KH)",
    unit: "Gym A (Mo)",
    order: 2,
    type: "Kraft",
    sets: 4,
    min: 6,
    max: 8,
    rest: 120,
    hint: "Pro Bein · +1–2 kg pro Hand, wenn alle Sätze 8 saubere Wdh. erreichen.",
  },
  {
    name: "Rumänisches Kreuzheben (RDL)",
    unit: "Gym A (Mo)",
    order: 3,
    type: "Kraft",
    sets: 4,
    min: 8,
    max: 8,
    rest: 120,
    back2Wk: true,
    hint: "Neutraler Rücken, kontrolliert absenken · Erst nach 2 schmerzfreien Wochen steigern!",
  },
  {
    name: "45°-Rückenstrecker (Hyperextensions)",
    unit: "Gym A (Mo)",
    order: 4,
    type: "Kraft",
    sets: 3,
    min: 10,
    max: 12,
    rest: 90,
    back2Wk: true,
    hint: "0 kg = Körpergewicht, später Zusatzgewicht · Erst nach 2 schmerzfreien Wochen steigern!",
  },
  {
    name: "Beinstrecker (Maschine)",
    unit: "Gym A (Mo)",
    order: 5,
    type: "Kraft",
    sets: 3,
    min: 10,
    max: 12,
    rest: 75,
    hint: "Isolierte Quadrizeps-Belastung ohne Druck auf den Rücken.",
  },
  {
    name: "Dead Bugs / Side Planks",
    unit: "Gym A (Mo)",
    order: 6,
    type: "Zeit",
    sets: 3,
    min: 40,
    max: 40,
    rest: 45,
    hint: "40 Sek. pro Satz · Tiefe Rumpfstabilität zum Schutz des unteren Rückens.",
  },
  {
    name: "Indoor-Bike: Kraftausdauer-Intervalle",
    unit: "Gym A (Mo)",
    order: 7,
    type: "Intervall",
    warmup: 300,
    rounds: 6,
    high: 45,
    low: 90,
    cooldown: 180,
    hint: "Hart @ 65–75 RPM / Locker weiterkurbeln (W1–2: 6×45/90 · W3: 7×45/90 · W4: 7×50/85 · W5: 8×45/90 · W6: 5×40/90)",
  },

  // === DIENSTAG: GYM B ===
  {
    name: "Warm-up: Schultern & Aufwärmsätze",
    unit: "Gym B (Di)",
    order: 1,
    type: "Warm-up",
    warmup: 300,
    hint: "Schulterkreisen, Band Pull-Aparts + je 2 leichte Aufwärmsätze OHP & Klimmzüge.",
  },
  {
    name: "Überkopfdrücken (OHP, mit Lehne)",
    unit: "Gym B (Di)",
    order: 2,
    type: "Kraft",
    sets: 4,
    min: 5,
    max: 6,
    rest: 150,
    hint: "Sitzend mit Lehne gegen Hohlkreuz · Basis für HSPU (+1–2 kg KH / +1,25–2,5 kg LH).",
  },
  {
    name: "Klimmzüge (+ Zusatzgewicht)",
    unit: "Gym B (Di)",
    order: 3,
    type: "Kraft",
    sets: 4,
    min: 4,
    max: 6,
    rest: 150,
    hint: "Krafterhalt & OAPU-Basis · +1,25–2,5 kg wenn alle Sätze 6 Wdh. schaffen.",
  },
  {
    name: "Dips (+ Zusatzgewicht)",
    unit: "Gym B (Di)",
    order: 4,
    type: "Kraft",
    sets: 4,
    min: 6,
    max: 8,
    rest: 120,
    hint: "Druckkraft Oberkörper · +1,25–2,5 kg wenn alle Sätze 8 Wdh. schaffen.",
  },
  {
    name: "Brustgestütztes Rudern",
    unit: "Gym B (Di)",
    order: 5,
    type: "Kraft",
    sets: 3,
    min: 8,
    max: 10,
    rest: 90,
    hint: "Oberer Rücken ohne Belastung für den unteren Rücken vom Vortag.",
  },
  {
    name: "Facepulls (Kabelzug)",
    unit: "Gym B (Di)",
    order: 6,
    type: "Kraft",
    sets: 3,
    min: 15,
    max: 15,
    rest: 60,
    hint: "Schultergesundheit als Ausgleich zu Dips, HSPU & Volleyball.",
  },
  {
    name: "Indoor-Bike: Zone 2",
    unit: "Gym B (Di)",
    order: 7,
    type: "Ausdauer",
    high: 2100,
    hint: "Konstant @ 80–90 RPM · 65–75 % HFmax, Sprechen möglich (W1–2: 35 Min. / 2100s · W3–5: 40 Min. / 2400s · W6: 30 Min. / 1800s)",
  },
]

export async function autoCreateAndSeedGymDatabases(
  token: string,
  parentPageId: string,
  onProgress?: (msg: string) => void
): Promise<GymDbConfig> {
  onProgress?.("Lege Datenbank „Trainingsplan“ in Notion an …")
  const planDb = await notionReq(token, "/databases", "POST", {
    parent: { type: "page_id", page_id: parentPageId },
    title: [{ type: "text", text: { content: "Trainingsplan (Gym & Bike)" } }],
    initial_data_source: {
      properties: {
        Name: { title: {} },
        Einheit: {
          select: {
            options: [
              { name: "Gym A (Mo)", color: "blue" },
              { name: "Gym B (Di)", color: "green" },
            ],
          },
        },
        Reihenfolge: { number: { format: "number" } },
        Typ: {
          select: {
            options: [
              { name: "Warm-up", color: "yellow" },
              { name: "Kraft", color: "blue" },
              { name: "Zeit", color: "purple" },
              { name: "Intervall", color: "red" },
              { name: "Ausdauer", color: "green" },
            ],
          },
        },
        Aktiv: { checkbox: {} },
        Saetze: { number: { format: "number" } },
        Ziel_Min: { number: { format: "number" } },
        Ziel_Max: { number: { format: "number" } },
        Pause_Sek: { number: { format: "number" } },
        Rueckenschutz_2Wo: { checkbox: {} },
        Warmup_Sek: { number: { format: "number" } },
        Runden: { number: { format: "number" } },
        High_Sek: { number: { format: "number" } },
        Low_Sek: { number: { format: "number" } },
        Cooldown_Sek: { number: { format: "number" } },
        Hinweis: { rich_text: {} },
      },
    },
  })

  const planDataSourceId: string | undefined = planDb?.data_sources?.[0]?.id
  if (!planDataSourceId) {
    throw new Error("Trainingsplan wurde angelegt, aber data_source_id fehlt in der Antwort.")
  }

  onProgress?.("Lege Datenbank „Satz-Protokoll“ in Notion an …")
  const logDb = await notionReq(token, "/databases", "POST", {
    parent: { type: "page_id", page_id: parentPageId },
    title: [{ type: "text", text: { content: "Satz-Protokoll (Gym)" } }],
    initial_data_source: {
      properties: {
        Eintrag: { title: {} },
        Datum: { date: {} },
        Session_ID: { rich_text: {} },
        Uebung: {
          type: "relation",
          relation: {
            data_source_id: planDataSourceId,
            type: "single_property",
            single_property: {},
          },
        },
        Satz_Nr: { number: { format: "number" } },
        Gewicht_kg: { number: { format: "number" } },
        Wert: { number: { format: "number" } },
        Sauber_Schmerzfrei: { checkbox: {} },
        Notiz: { rich_text: {} },
      },
    },
  })

  const logDataSourceId: string | undefined = logDb?.data_sources?.[0]?.id
  if (!logDataSourceId) {
    throw new Error("Satz-Protokoll wurde angelegt, aber data_source_id fehlt in der Antwort.")
  }

  const total = INITIAL_TRAINING_PLAN_ROWS.length
  for (let i = 0; i < total; i += 4) {
    const batch = INITIAL_TRAINING_PLAN_ROWS.slice(i, i + 4)
    onProgress?.(`Befülle Trainingsplan (${Math.min(total, i + batch.length)} / ${total}) …`)
    await Promise.all(
      batch.map((r) =>
        notionReq(token, "/pages", "POST", {
          parent: { type: "data_source_id", data_source_id: planDataSourceId },
          properties: {
            Name: { title: [{ text: { content: r.name } }] },
            Einheit: { select: { name: r.unit } },
            Reihenfolge: { number: r.order },
            Typ: { select: { name: r.type } },
            Aktiv: { checkbox: true },
            ...(r.sets != null ? { Saetze: { number: r.sets } } : {}),
            ...(r.min != null ? { Ziel_Min: { number: r.min } } : {}),
            ...(r.max != null ? { Ziel_Max: { number: r.max } } : {}),
            ...(r.rest != null ? { Pause_Sek: { number: r.rest } } : {}),
            Rueckenschutz_2Wo: { checkbox: Boolean(r.back2Wk) },
            ...(r.warmup != null ? { Warmup_Sek: { number: r.warmup } } : {}),
            ...(r.rounds != null ? { Runden: { number: r.rounds } } : {}),
            ...(r.high != null ? { High_Sek: { number: r.high } } : {}),
            ...(r.low != null ? { Low_Sek: { number: r.low } } : {}),
            ...(r.cooldown != null ? { Cooldown_Sek: { number: r.cooldown } } : {}),
            ...(r.hint ? { Hinweis: { rich_text: [{ text: { content: r.hint } }] } } : {}),
          },
        })
      )
    )
  }

  const cfg: GymDbConfig = { planDataSourceId, logDataSourceId }
  saveDbConfig(cfg)
  return cfg
}

function readText(prop: any): string {
  const arr = prop?.title || prop?.rich_text || []
  return arr.map((x: any) => x.plain_text || "").join("").trim()
}

function parsePlanRow(row: any): PlanExercise | null {
  const p = row.properties || {}
  const name = readText(p.Name)
  if (!name) return null
  const active = p.Aktiv?.checkbox !== false
  const unit = p.Einheit?.select?.name || "Gym"
  const type = (p.Typ?.select?.name || "Kraft") as ExerciseType
  if ((type as string) === "Steuerung" || unit === "Steuerung") return null

  return {
    id: row.id,
    name,
    unit,
    order: typeof p.Reihenfolge?.number === "number" ? p.Reihenfolge.number : 99,
    type,
    active,
    sets: typeof p.Saetze?.number === "number" && p.Saetze.number > 0 ? p.Saetze.number : 3,
    targetMin: typeof p.Ziel_Min?.number === "number" ? p.Ziel_Min.number : 8,
    targetMax: typeof p.Ziel_Max?.number === "number" ? p.Ziel_Max.number : 8,
    restSec: typeof p.Pause_Sek?.number === "number" ? p.Pause_Sek.number : 90,
    backProtection2Wk: Boolean(p.Rueckenschutz_2Wo?.checkbox),
    warmupSec: typeof p.Warmup_Sek?.number === "number" ? p.Warmup_Sek.number : 0,
    rounds: typeof p.Runden?.number === "number" && p.Runden.number > 0 ? p.Runden.number : 6,
    highSec: typeof p.High_Sek?.number === "number" && p.High_Sek.number > 0 ? p.High_Sek.number : 45,
    lowSec: typeof p.Low_Sek?.number === "number" && p.Low_Sek.number > 0 ? p.Low_Sek.number : 90,
    cooldownSec: typeof p.Cooldown_Sek?.number === "number" ? p.Cooldown_Sek.number : 0,
    hint: readText(p.Hinweis),
  }
}

function parseExerciseNameFromLogTitle(entryTitle: string): string {
  // Format written by uploadWorkoutSession: "${unit} · ${exName} #${setNumber}"
  const withoutSet = entryTitle.replace(/\s*#\d+\s*$/, "").trim()
  const sepIdx = withoutSet.indexOf(" · ")
  return (sepIdx >= 0 ? withoutSet.slice(sepIdx + 3) : withoutSet).trim().toLowerCase()
}

export async function fetchGymPlanAndHistory(token: string, cfg: GymDbConfig): Promise<LoadedGymPlan> {
  const logSortPrimary = {
    sorts: [
      { property: "Datum", direction: "descending" },
      { timestamp: "created_time", direction: "descending" },
    ],
  }
  const logSortFallback = {
    sorts: [{ timestamp: "created_time", direction: "descending" }],
  }

  let effectiveLogQueryBody: Record<string, any> = logSortPrimary
  const fetchFirstLogPage = async () => {
    try {
      return await queryPage(token, cfg.logDataSourceId, logSortPrimary, null)
    } catch {
      effectiveLogQueryBody = logSortFallback
      return await queryPage(token, cfg.logDataSourceId, logSortFallback, null)
    }
  }

  const [planRows, firstLogPage] = await Promise.all([
    queryAll(
      token,
      cfg.planDataSourceId,
      { sorts: [{ property: "Reihenfolge", direction: "ascending" }] },
      2
    ),
    fetchFirstLogPage(),
  ])

  const allExercises = planRows
    .filter((r) => !r.archived && !r.in_trash)
    .map(parsePlanRow)
    .filter((x): x is PlanExercise => x !== null)

  const byId = new Map<string, PlanExercise>()
  const byNormName = new Map<string, PlanExercise>()
  const exercisesByUnit: Record<string, PlanExercise[]> = {}
  const units: string[] = []

  for (const ex of allExercises) {
    byId.set(ex.id, ex)
    const normName = ex.name.trim().toLowerCase()
    if (normName && (!byNormName.has(normName) || ex.active)) {
      byNormName.set(normName, ex)
    }
    if (!ex.active) continue
    if (!exercisesByUnit[ex.unit]) {
      exercisesByUnit[ex.unit] = []
      units.push(ex.unit)
    }
    exercisesByUnit[ex.unit].push(ex)
  }

  for (const u of units) {
    exercisesByUnit[u].sort((a, b) => a.order - b.order)
  }

  const trackableExercises = allExercises.filter((ex) => ex.type !== "Warm-up")
  const seenSessionsPerExercise = new Map<string, Set<string>>()

  const resolveLogRowExerciseId = (r: any): string | undefined => {
    const p = r.properties || {}
    const rels: any[] = Array.isArray(p.Uebung?.relation) ? p.Uebung.relation : []
    for (const rel of rels) {
      if (typeof rel?.id === "string" && byId.has(rel.id)) {
        return rel.id
      }
    }
    const parsedName = parseExerciseNameFromLogTitle(readText(p.Eintrag))
    if (parsedName && byNormName.has(parsedName)) {
      return byNormName.get(parsedName)!.id
    }
    return typeof rels[0]?.id === "string" ? rels[0].id : undefined
  }

  const recordSeenRows = (rows: any[]) => {
    for (const r of rows) {
      if (r.archived || r.in_trash) continue
      const exId = resolveLogRowExerciseId(r)
      if (!exId) continue
      const p = r.properties || {}
      const resolved = resolveEntryDate(r)
      const sessionKey = readText(p.Session_ID) || resolved?.isoDay || ""
      if (!sessionKey) continue
      let set = seenSessionsPerExercise.get(exId)
      if (!set) {
        set = new Set<string>()
        seenSessionsPerExercise.set(exId, set)
      }
      set.add(sessionKey)
    }
  }

  const allExercisesCovered = () =>
    trackableExercises.every((ex) => {
      const neededSessions = ex.backProtection2Wk ? 2 : 1
      return (seenSessionsPerExercise.get(ex.id)?.size ?? 0) >= neededSessions
    })

  // Paginate deep enough (up to 12 pages = 1,200 set rows / ~65 workouts) so exercises skipped
  // for weeks or months still find their true last execution, stopping early once all are covered!
  const logRows: any[] = [...firstLogPage.results]
  recordSeenRows(firstLogPage.results)
  let nextCursor = firstLogPage.nextCursor
  let logPagesFetched = 1
  const MAX_HISTORY_PAGES = 12

  while (nextCursor && logPagesFetched < MAX_HISTORY_PAGES && !allExercisesCovered()) {
    const page = await queryPage(token, cfg.logDataSourceId, effectiveLogQueryBody, nextCursor)
    logRows.push(...page.results)
    recordSeenRows(page.results)
    nextCursor = page.nextCursor
    logPagesFetched++
  }

  const now = new Date()
  const todayUtc = berlinDateKey(now)
  const todayWeekdayIdx = (new Date(todayUtc).getUTCDay() + 6) % 7
  const weekStartUtc = todayUtc - todayWeekdayIdx * DAY_MS
  const weekUnitsPerDay: string[][] = Array.from({ length: 7 }, () => [])

  interface RawSessionBucket {
    sessionKey: string
    ts: number
    dateLabel: string
    sets: {
      setNumber: number
      weightKg: number
      value: number
      cleanPainFree: boolean
      note: string
    }[]
  }

  const sessionsByExercise = new Map<string, RawSessionBucket[]>()
  const syncedSessionIds = new Set<string>()

  const pushSetToBucket = (
    exId: string,
    sessionKey: string,
    ts: number,
    dateLabel: string,
    setEntry: {
      setNumber: number
      weightKg: number
      value: number
      cleanPainFree: boolean
      note: string
    }
  ) => {
    let list = sessionsByExercise.get(exId)
    if (!list) {
      list = []
      sessionsByExercise.set(exId, list)
    }
    let bucket = list.find((b) => b.sessionKey === sessionKey)
    if (!bucket) {
      bucket = {
        sessionKey,
        ts,
        dateLabel,
        sets: [],
      }
      list.push(bucket)
    } else if (ts > bucket.ts) {
      bucket.ts = ts
      bucket.dateLabel = dateLabel
    }
    bucket.sets.push(setEntry)
  }

  for (const r of logRows) {
    if (r.archived || r.in_trash) continue
    const resolved = resolveEntryDate(r)
    if (!resolved) continue
    const p = r.properties || {}
    const relId = resolveLogRowExerciseId(r)
    const ts = resolved.sortTs

    // Track which workout unit was completed on each day of the current week (Mo..So)
    const dayIdx = Math.round((resolved.dayUtc - weekStartUtc) / DAY_MS)
    if (dayIdx >= 0 && dayIdx < 7) {
      const entryTitle = readText(p.Eintrag)
      const rawUnit = entryTitle.includes(" · ")
        ? entryTitle.split(" · ")[0]
        : relId && byId.has(relId)
          ? byId.get(relId)!.unit
          : ""
      const label = shortUnitLabel(rawUnit)
      if (label && !weekUnitsPerDay[dayIdx].includes(label)) {
        weekUnitsPerDay[dayIdx].push(label)
      }
    }

    if (!relId) continue
    const explicitSessionId = readText(p.Session_ID)
    if (explicitSessionId) {
      syncedSessionIds.add(explicitSessionId)
    }
    const sessionKey = explicitSessionId || resolved.isoDay
    const setNumber = typeof p.Satz_Nr?.number === "number" ? p.Satz_Nr.number : 1
    const weightKg = typeof p.Gewicht_kg?.number === "number" ? p.Gewicht_kg.number : 0
    const value = typeof p.Wert?.number === "number" ? p.Wert.number : 0
    const cleanPainFree = p.Sauber_Schmerzfrei?.checkbox !== false
    const note = readText(p.Notiz)

    pushSetToBucket(relId, sessionKey, ts, resolved.dateLabel, {
      setNumber,
      weightKg,
      value,
      cleanPainFree,
      note,
    })
  }

  // Also include any finished offline workouts still waiting in local outbox
  for (const pending of getOutbox()) {
    if (!pending || syncedSessionIds.has(pending.sessionId)) continue
    const dt = new Date(pending.finishedAtIso)
    const ts = Number.isNaN(dt.getTime()) ? Date.now() : dt.getTime()
    const dLabel = Number.isNaN(dt.getTime()) ? "Offline" : dateFmt.format(dt)
    for (const entry of pending.entries || []) {
      pushSetToBucket(entry.exerciseId, pending.sessionId, ts, dLabel, {
        setNumber: entry.setNumber,
        weightKg: entry.weightKg,
        value: entry.value,
        cleanPainFree: entry.cleanPainFree,
        note: entry.note,
      })
    }
  }

  const historyByExercise: Record<string, PreviousSessionSummary> = {}

  for (const ex of allExercises) {
    const buckets = sessionsByExercise.get(ex.id)
    if (!buckets || buckets.length === 0) continue
    buckets.sort((a, b) => b.ts - a.ts)
    for (const b of buckets) {
      b.sets.sort((a, c) => a.setNumber - c.setNumber)
    }

    const latest = buckets[0]
    const sessionQualifies = (b: RawSessionBucket) =>
      b.sets.length >= ex.sets &&
      b.sets.every((s) => s.value >= ex.targetMax && s.cleanPainFree)

    let readyToIncrease = false
    if (ex.type === "Kraft") {
      if (ex.backProtection2Wk) {
        readyToIncrease = buckets.length >= 2 && sessionQualifies(buckets[0]) && sessionQualifies(buckets[1])
      } else {
        readyToIncrease = sessionQualifies(buckets[0])
      }
    }

    const hadPainWarning = latest.sets.some((s) => !s.cleanPainFree)
    historyByExercise[ex.id] = {
      dateLabel: latest.dateLabel,
      sets: latest.sets,
      readyToIncrease,
      hadPainWarning,
    }
  }

  const thisWeekDays: WeekWorkoutDay[] = WEEK_DAYS.map((dayLabel, idx) => ({
    dayLabel,
    isToday: idx === todayWeekdayIdx,
    unitsDone: weekUnitsPerDay[idx],
  }))

  const result: LoadedGymPlan = {
    units,
    exercisesByUnit,
    allExercises,
    historyByExercise,
    thisWeekDays,
    fetchedAt: Date.now(),
  }

  Storage.set(PLAN_CACHE_KEY, result)
  return result
}

function buildHabitLogDayFilter(targetDayUtc: number): Record<string, any> {
  const minDateStr = isoDateFromUtc(targetDayUtc - DAY_MS)
  const maxDateStr = isoDateFromUtc(targetDayUtc + DAY_MS)
  const minCreatedIso = new Date(targetDayUtc - DAY_MS).toISOString()
  const maxCreatedIso = new Date(targetDayUtc + 2 * DAY_MS).toISOString()

  return {
    or: [
      {
        and: [
          { property: "Datum", date: { on_or_after: minDateStr } },
          { property: "Datum", date: { on_or_before: maxDateStr } },
        ],
      },
      {
        and: [
          { property: "Datum", date: { is_empty: true } },
          { timestamp: "created_time", created_time: { on_or_after: minCreatedIso } },
          { timestamp: "created_time", created_time: { before: maxCreatedIso } },
        ],
      },
    ],
  }
}

async function queryHabitLogsForDay(token: string, targetDayUtc: number): Promise<any[]> {
  try {
    return await queryAll(
      token,
      HABIT_LOG_DATA_SOURCE_ID,
      { filter: buildHabitLogDayFilter(targetDayUtc) },
      2
    )
  } catch {
    return await queryAll(
      token,
      HABIT_LOG_DATA_SOURCE_ID,
      {
        filter: {
          and: [
            {
              timestamp: "created_time",
              created_time: { on_or_after: new Date(targetDayUtc - DAY_MS).toISOString() },
            },
            {
              timestamp: "created_time",
              created_time: { before: new Date(targetDayUtc + 2 * DAY_MS).toISOString() },
            },
          ],
        },
      },
      2
    )
  }
}

async function autoMarkGymHabitDone(token: string, finishedAtIso?: string): Promise<void> {
  try {
    const nowDayUtc = berlinDateKey(new Date())
    const parsedFinish = finishedAtIso ? new Date(finishedAtIso) : null
    const targetDayUtc =
      parsedFinish && !Number.isNaN(parsedFinish.getTime())
        ? berlinDateKey(parsedFinish)
        : nowDayUtc

    const [habitRows, candidateLogs] = await Promise.all([
      queryAll(token, HABITS_DATA_SOURCE_ID, {}, 1),
      queryHabitLogsForDay(token, targetDayUtc),
    ])

    const gymRow = habitRows.find((r) => {
      const title = readText(r.properties?.Name).toLowerCase()
      return title === "gym" || title.startsWith("gym ")
    })
    if (!gymRow) return

    const alreadyLogged = candidateLogs.some((r) => {
      if (r.archived || r.in_trash) return false
      const resolved = resolveEntryDate(r)
      if (!resolved || resolved.dayUtc !== targetDayUtc) return false
      return (
        Array.isArray(r.properties?.Gewohnheit?.relation) &&
        r.properties.Gewohnheit.relation.some((rel: any) => rel.id === gymRow.id)
      )
    })
    if (alreadyLogged) return

    const baseProps: Record<string, any> = {
      Eintrag: { title: [{ text: { content: "Erledigt" } }] },
      Gewohnheit: { relation: [{ id: gymRow.id }] },
    }

    if (targetDayUtc !== nowDayUtc) {
      try {
        await notionReq(token, "/pages", "POST", {
          parent: { type: "data_source_id", data_source_id: HABIT_LOG_DATA_SOURCE_ID },
          properties: {
            ...baseProps,
            Datum: { date: { start: isoDateFromUtc(targetDayUtc) } },
          },
        })
        return
      } catch {
        // Fallback if Datum write is rejected for any reason
      }
    }

    await notionReq(token, "/pages", "POST", {
      parent: { type: "data_source_id", data_source_id: HABIT_LOG_DATA_SOURCE_ID },
      properties: baseProps,
    })
  } catch {
    // Non-fatal: workout sets are already saved
  }
}

export async function uploadWorkoutSession(
  token: string,
  cfg: GymDbConfig,
  upload: PendingWorkoutUpload,
  exerciseNamesById: Record<string, string>
): Promise<void> {
  const entries = upload.entries
  for (let i = 0; i < entries.length; i += 4) {
    const batch = entries.slice(i, i + 4)
    await Promise.all(
      batch.map((e) => {
        const exName = exerciseNamesById[e.exerciseId] || "Übung"
        const title = `${upload.unit} · ${exName} #${e.setNumber}`
        return notionReq(token, "/pages", "POST", {
          parent: { type: "data_source_id", data_source_id: cfg.logDataSourceId },
          properties: {
            Eintrag: { title: [{ text: { content: title } }] },
            Datum: { date: { start: upload.finishedAtIso } },
            Session_ID: { rich_text: [{ text: { content: e.sessionId } }] },
            Uebung: { relation: [{ id: e.exerciseId }] },
            Satz_Nr: { number: e.setNumber },
            Gewicht_kg: { number: e.weightKg },
            Wert: { number: e.value },
            Sauber_Schmerzfrei: { checkbox: e.cleanPainFree },
            ...(e.note ? { Notiz: { rich_text: [{ text: { content: e.note } }] } } : {}),
          },
        })
      })
    )
  }

  await autoMarkGymHabitDone(token, upload.finishedAtIso)
}

export async function flushPendingOutbox(
  token: string,
  cfg: GymDbConfig,
  plan: LoadedGymPlan | null
): Promise<number> {
  const queue = getOutbox()
  if (queue.length === 0) return 0

  const namesById: Record<string, string> = {}
  if (plan) {
    for (const ex of plan.allExercises || []) {
      namesById[ex.id] = ex.name
    }
  }

  let uploadedCount = 0
  const remaining: PendingWorkoutUpload[] = []

  for (let i = 0; i < queue.length; i++) {
    try {
      await uploadWorkoutSession(token, cfg, queue[i], namesById)
      uploadedCount++
    } catch {
      remaining.push(...queue.slice(i))
      break
    }
  }

  saveOutbox(remaining)
  return uploadedCount
}
