import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import express, { Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import type {
  ActiveTransmission,
  BmSlot,
  BrandMeisterDevice,
  CallRecord,
  FeedMode,
  HardwareHealth,
  HotspotState,
  LocalDirectoryStatus,
  LocalLogStatus,
  RadioIdUser,
  ServerWsMessage,
  TelemetryPoint,
  TimeSlot,
  TrafficSource,
} from './src/types/dmr.ts';
import { resolveTalkgroupName } from './src/lib/dmrData.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Server-only tokens: never hardcoded, read from env with ephemeral boot fallback for ingest preview
const ENV_INGEST_TOKEN = (process.env.HOTSPOT_INGEST_TOKEN || '').trim();
const ACTIVE_INGEST_TOKEN = ENV_INGEST_TOKEN || crypto.randomBytes(18).toString('hex');
const BRANDMEISTER_API_KEY = (process.env.BRANDMEISTER_API_KEY || '').trim();
const RADIOID_API_TOKEN = (process.env.RADIOID_API_TOKEN || '').trim().replace(/^["']|["']$/g, '');
const RADIOID_USER_AGENT = (process.env.RADIOID_USER_AGENT || '').trim() || 'HotspotWatch/1.0 (personal DMR monitor)';

// Self-hosted home LAN / Pi-Star local log configuration (strictly server env vars)
const MMDVM_LOG_DIR = path.resolve((process.env.MMDVM_LOG_DIR || '/var/log/pi-star').trim());
const MMDVM_INI_PATH = path.resolve((process.env.MMDVM_INI_PATH || '/etc/mmdvmhost').trim());
const RADIOID_CSV_PATH = path.resolve(
  (process.env.RADIOID_CSV_PATH || path.join(__dirname, 'data', 'user.csv')).trim(),
);
const CALL_LOG_PATH = path.resolve(
  (process.env.CALL_LOG_PATH || path.join(__dirname, 'data', 'recent-calls.json')).trim(),
);
const ENV_HOTSPOT_MODE = (process.env.HOTSPOT_MODE || '').trim().toLowerCase();
const HOST_BIND = (process.env.HOST_BIND || '0.0.0.0').trim();

const MAX_RECENT_CALLS = 180;
const MAX_TELEMETRY_POINTS = 90;

const CALLSIGN_RE = /^[A-Z0-9]{3,10}$/i;
const NUMERIC_ID_RE = /^\d{4,10}$/;

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, maxLen);
}

function normalizeCallTarget(
  rawTalkgroup: unknown,
  rawTarget: unknown,
  rawCallType: unknown,
  fallback?: { talkgroup: number; target?: string; callType?: 'group' | 'private' },
): { talkgroup: number; target: string; callType: 'group' | 'private'; talkgroupName: string } {
  const explicitType: 'group' | 'private' | undefined =
    rawCallType === 'private' ? 'private' : rawCallType === 'group' ? 'group' : undefined;
  const cleanedTarget = sanitizeText(rawTarget, 24).toUpperCase();
  const numTg = Number(rawTalkgroup);
  const hasValidNum = rawTalkgroup !== undefined && rawTalkgroup !== null && rawTalkgroup !== '' && Number.isFinite(numTg) && numTg >= 0 && numTg <= 16777215;

  if (cleanedTarget) {
    const isTgTarget = /^TG\s+\d+$/i.test(cleanedTarget);
    const callType: 'group' | 'private' = explicitType ?? (isTgTarget ? 'group' : 'private');
    const talkgroup = hasValidNum ? Math.round(numTg) : (isTgTarget ? Number(cleanedTarget.replace(/\D+/g, '')) : /^\d+$/.test(cleanedTarget) ? Number(cleanedTarget) : 0);
    const talkgroupName =
      callType === 'private' && talkgroup === 0
        ? 'Private call'
        : resolveTalkgroupName(talkgroup);
    return { talkgroup, target: cleanedTarget, callType, talkgroupName };
  }

  if (hasValidNum) {
    const talkgroup = Math.round(numTg);
    const callType: 'group' | 'private' =
      explicitType ?? (talkgroup === 0 || talkgroup === 9990 || talkgroup === 4000 ? 'private' : 'group');
    const target =
      talkgroup === 0
        ? fallback?.target || 'Private'
        : callType === 'private'
          ? String(talkgroup)
          : `TG ${talkgroup}`;
    const talkgroupName =
      callType === 'private' && talkgroup === 0
        ? 'Private call'
        : resolveTalkgroupName(talkgroup);
    return { talkgroup, target, callType, talkgroupName };
  }

  const fbTg = fallback?.talkgroup ?? 0;
  const fbType = fallback?.callType ?? (fbTg === 0 || fbTg === 9990 || fbTg === 4000 ? 'private' : 'group');
  const fbTarget = fallback?.target || (fbTg > 0 ? (fbType === 'private' ? String(fbTg) : `TG ${fbTg}`) : 'Private');
  return {
    talkgroup: fbTg,
    target: fbTarget,
    callType: fbType,
    talkgroupName: fbType === 'private' && fbTg === 0 ? 'Private call' : resolveTalkgroupName(fbTg),
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function timingSafeBearerMatch(authHeader: string | undefined, expected: string): boolean {
  if (!authHeader || !expected) return false;
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return false;
  const provided = Buffer.from(parts[1], 'utf8');
  const target = Buffer.from(expected, 'utf8');
  if (provided.length !== target.length) return false;
  return crypto.timingSafeEqual(provided, target);
}

// Simple per-IP sliding window rate limiter
const rateBuckets = new Map<string, number[]>();
function allowRate(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const prev = rateBuckets.get(key) || [];
  const kept = prev.filter((t) => now - t < windowMs);
  if (kept.length >= maxRequests) {
    rateBuckets.set(key, kept);
    return false;
  }
  kept.push(now);
  rateBuckets.set(key, kept);
  return true;
}

// Offline RadioID user.csv directory (loaded lazily & reloaded if file changes)
let csvByCallsign = new Map<string, RadioIdUser>();
let csvById = new Map<number, RadioIdUser>();
let csvMtimeMs = 0;
let csvLoadedCount = 0;
let csvLoading = false;

function parseCsvRow(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

async function ensureLocalCsvLoaded(forceLog = false): Promise<void> {
  if (csvLoading) return;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(RADIOID_CSV_PATH);
    if (!stat.isFile()) return;
  } catch {
    if (csvLoadedCount > 0) {
      csvByCallsign = new Map();
      csvById = new Map();
      csvMtimeMs = 0;
      csvLoadedCount = 0;
    }
    return;
  }
  if (stat.mtimeMs === csvMtimeMs && csvLoadedCount > 0) return;

  csvLoading = true;
  const nextByCall = new Map<string, RadioIdUser>();
  const nextById = new Map<number, RadioIdUser>();

  try {
    const stream = fs.createReadStream(RADIOID_CSV_PATH, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    let idxId = 0;
    let idxCall = 1;
    let idxFname = 2;
    let idxSurname = 3;
    let idxCity = 4;
    let idxState = 5;
    let idxCountry = 6;
    let sawHeader = false;

    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      const cols = parseCsvRow(line);
      if (!sawHeader) {
        const lower = cols.map((c) => c.trim().toLowerCase());
        const findCol = (...names: string[]) => lower.findIndex((h) => names.includes(h));
        const idCol = findCol('radio_id', 'dmr_id', 'id');
        const callCol = findCol('callsign', 'call');
        if (idCol !== -1 && callCol !== -1) {
          idxId = idCol;
          idxCall = callCol;
          idxFname = findCol('first_name', 'fname', 'firstname', 'name');
          idxSurname = findCol('last_name', 'surname', 'lastname');
          idxCity = findCol('city');
          idxState = findCol('state', 'province', 'region');
          idxCountry = findCol('country');
          sawHeader = true;
          continue;
        }
        sawHeader = true;
      }

      const idNum = Number((cols[idxId] || '').trim());
      const callsign = sanitizeText(cols[idxCall], 12).toUpperCase();
      if (!Number.isInteger(idNum) || idNum <= 0 || !CALLSIGN_RE.test(callsign)) continue;

      const user: RadioIdUser = {
        id: idNum,
        callsign,
        fname: idxFname >= 0 ? sanitizeText(cols[idxFname], 24) : '',
        surname: idxSurname >= 0 ? sanitizeText(cols[idxSurname], 24) : '',
        city: idxCity >= 0 ? sanitizeText(cols[idxCity], 30) : '',
        state: idxState >= 0 ? sanitizeText(cols[idxState], 30) : '',
        country: idxCountry >= 0 ? sanitizeText(cols[idxCountry], 32) : '',
      };
      nextById.set(idNum, user);
      if (!nextByCall.has(callsign)) {
        nextByCall.set(callsign, user);
      }
    }

    csvByCallsign = nextByCall;
    csvById = nextById;
    csvMtimeMs = stat.mtimeMs;
    csvLoadedCount = nextById.size;
    if (forceLog || csvLoadedCount > 0) {
      console.log(`Loaded offline RadioID directory: ${csvLoadedCount.toLocaleString()} records from ${RADIOID_CSV_PATH}`);
    }
  } catch (err) {
    console.warn(`Failed to load offline RadioID CSV (${RADIOID_CSV_PATH}):`, err instanceof Error ? err.message : err);
  } finally {
    csvLoading = false;
  }
}

function getLocalDirectoryStatus(): LocalDirectoryStatus {
  return {
    available: csvLoadedCount > 0,
    path: RADIOID_CSV_PATH,
    count: csvLoadedCount,
    updatedAt: csvMtimeMs > 0 ? Math.round(csvMtimeMs) : null,
  };
}

// In-memory TTL cache for RadioID lookups (15 min)
const radioIdCache = new Map<string, { expires: number; data: RadioIdUser[] }>();
const operatorInFlight = new Map<string, Promise<RadioIdUser | null>>();

function getCachedOperator(callsign: string): RadioIdUser | null {
  const upper = callsign.toUpperCase();
  const localMatch = csvByCallsign.get(upper);
  if (localMatch) return localMatch;
  const key = `call:${upper}`;
  const cached = radioIdCache.get(key);
  if (!cached || cached.expires <= Date.now()) return null;
  return cached.data[0] || null;
}

function formatOperatorMeta(
  callsign: string,
  user: RadioIdUser | null,
  fallbackLocation: string,
): { name: string; location: string; dmrId: number } {
  if (!user) {
    return { name: callsign, location: fallbackLocation, dmrId: 0 };
  }
  const fullName = [user.fname, user.surname]
    .map((s) => sanitizeText(s, 24))
    .filter(Boolean)
    .join(' ')
    .trim();
  const loc = [sanitizeText(user.city, 30), sanitizeText(user.state, 30)]
    .filter(Boolean)
    .join(', ')
    || sanitizeText(user.country, 32)
    || fallbackLocation;
  return {
    name: fullName || callsign,
    location: loc,
    dmrId: Number.isInteger(user.id) && user.id > 0 ? user.id : 0,
  };
}

function buildRadioIdHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': RADIOID_USER_AGENT,
    Accept: 'application/json',
  };
  if (RADIOID_API_TOKEN) {
    headers['X-API-Token'] = RADIOID_API_TOKEN;
  }
  return headers;
}

async function formatRadioIdError(response: globalThis.Response): Promise<string> {
  const keyStatus = sanitizeText(response.headers.get('x-radioid-api-key'), 32);
  let detail = '';
  try {
    const contentType = response.headers.get('content-type') || '';
    const text = await response.text();
    if (contentType.includes('application/json')) {
      const parsed = JSON.parse(text) as { error?: unknown; message?: unknown; detail?: unknown };
      detail = sanitizeText(parsed.error || parsed.message || parsed.detail, 140);
    } else if (/cloudflare|attention required|just a moment/i.test(text)) {
      detail = 'Blocked by Cloudflare / WAF challenge';
    }
  } catch {
    // Ignore unreadable error body
  }
  const parts = [`RadioID returned status ${response.status}`];
  if (keyStatus) parts.push(`key: ${keyStatus}`);
  if (detail) parts.push(detail);
  return `${parts.join(' · ')}.`;
}

async function lookupOperatorByCallsign(callsign: string): Promise<RadioIdUser | null> {
  const upper = callsign.toUpperCase();
  if (!CALLSIGN_RE.test(upper)) return null;
  const cacheKey = `call:${upper}`;
  const cached = radioIdCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return cached.data[0] || null;
  }
  const existing = operatorInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<RadioIdUser | null> => {
    try {
      const response = await fetch(
        `https://radioid.net/api/dmr/user/?callsign=${encodeURIComponent(upper)}`,
        { headers: buildRadioIdHeaders(), signal: AbortSignal.timeout(5000) },
      );
      if (!response.ok) {
        const msg = await formatRadioIdError(response);
        console.warn(`[RadioID auto-lookup] ${msg}`);
        return null;
      }
      const json = (await response.json()) as { results?: RadioIdUser[] };
      const results = Array.isArray(json.results) ? json.results.slice(0, 10) : [];
      // Cache hits for 15 min, misses for 5 min to avoid hammering RadioID
      radioIdCache.set(cacheKey, {
        expires: Date.now() + (results.length > 0 ? 15 * 60_000 : 5 * 60_000),
        data: results,
      });
      return results[0] || null;
    } catch {
      return null;
    } finally {
      operatorInFlight.delete(cacheKey);
    }
  })();

  operatorInFlight.set(cacheKey, task);
  return task;
}

function enrichCallInBackground(callsign: string, fallbackLocation: string): void {
  if (!RADIOID_API_TOKEN) return;
  const upper = callsign.toUpperCase();
  if (getCachedOperator(upper)) return;
  void lookupOperatorByCallsign(upper).then((user) => {
    if (!user) return;
    const meta = formatOperatorMeta(upper, user, fallbackLocation);
    if (state.active && state.active.callsign === upper && state.active.name === upper) {
      state.active = {
        ...state.active,
        name: meta.name,
        location: meta.location,
        dmrId: state.active.dmrId || meta.dmrId,
      };
      broadcast({ type: 'call:update', payload: { active: state.active } });
    }
    let updatedRecent = false;
    const cutoff = Date.now() - 2 * 60_000;
    for (let i = 0; i < state.recentCalls.length; i += 1) {
      const c = state.recentCalls[i];
      if (c.timestamp < cutoff) break;
      if (c.callsign === upper && c.name === upper) {
        state.recentCalls[i] = {
          ...c,
          name: meta.name,
          location: meta.location,
          dmrId: c.dmrId || meta.dmrId,
        };
        updatedRecent = true;
      }
    }
    if (updatedRecent) {
      broadcast({ type: 'state:init', payload: state });
    }
  });
}

// Sample roster strictly used when mode === 'sample'
const SAMPLE_STATIONS = [
  { callsign: 'W7KLM', dmrId: 3153821, name: 'David', location: 'Seattle, WA', tg: 3100, slot: 2 as TimeSlot },
  { callsign: 'K6MNR', dmrId: 3106492, name: 'Elena', location: 'Sacramento, CA', tg: 3106, slot: 2 as TimeSlot },
  { callsign: 'N5TQR', dmrId: 3148204, name: 'Marcus', location: 'Austin, TX', tg: 3100, slot: 2 as TimeSlot },
  { callsign: 'G4BXT', dmrId: 2351908, name: 'Hannah', location: 'Bristol, UK', tg: 91, slot: 1 as TimeSlot },
  { callsign: 'DL2KVA', dmrId: 2624715, name: 'Stefan', location: 'Munich, DE', tg: 91, slot: 1 as TimeSlot },
  { callsign: 'VE3RHP', dmrId: 3023441, name: 'Claire', location: 'Ottawa, ON', tg: 93, slot: 1 as TimeSlot },
  { callsign: 'KD0FWP', dmrId: 3107812, name: 'Trevor', location: 'Denver, CO', tg: 3107, slot: 2 as TimeSlot },
  { callsign: 'W4HBC', dmrId: 3112604, name: 'Rachel', location: 'Tampa, FL', tg: 3100, slot: 2 as TimeSlot },
  { callsign: 'KC2JZN', dmrId: 3136910, name: 'Omar', location: 'Albany, NY', tg: 93, slot: 1 as TimeSlot },
  { callsign: 'VK2DLS', dmrId: 5052319, name: 'Liam', location: 'Sydney, AU', tg: 91, slot: 1 as TimeSlot },
];

function createSeedCalls(): CallRecord[] {
  const now = Date.now();
  const records: CallRecord[] = [];
  for (let i = 0; i < 18; i += 1) {
    const s = SAMPLE_STATIONS[i % SAMPLE_STATIONS.length];
    const source: TrafficSource = i % 5 === 0 ? 'RF' : 'Net';
    const ts = now - (i + 1) * 48_000 - Math.floor(Math.random() * 20_000);
    const ber = source === 'RF' ? +(0.35 + Math.random() * 1.4).toFixed(2) : +(0.04 + Math.random() * 0.25).toFixed(2);
    const rssi = source === 'RF' ? Math.round(-68 - Math.random() * 24) : Math.round(-106 - Math.random() * 14);
    const loss = source === 'RF' ? +(Math.random() * 0.6).toFixed(1) : +(Math.random() * 1.2).toFixed(1);
    records.push({
      id: `seed-${ts}-${i}`,
      timestamp: ts,
      callsign: s.callsign,
      dmrId: s.dmrId,
      name: s.name,
      location: s.location,
      talkgroup: s.tg,
      talkgroupName: resolveTalkgroupName(s.tg),
      slot: s.slot,
      source,
      durationSec: +(3.4 + Math.random() * 18.2).toFixed(1),
      ber,
      rssi,
      loss,
    });
  }
  return records;
}

function createSeedTelemetry(): TelemetryPoint[] {
  const now = Date.now();
  const pts: TelemetryPoint[] = [];
  for (let i = MAX_TELEMETRY_POINTS - 1; i >= 0; i -= 1) {
    const active = i % 14 >= 2 && i % 14 <= 6;
    pts.push({
      timestamp: now - i * 1000,
      ber: active ? +(0.18 + Math.random() * 0.85).toFixed(2) : 0,
      rssi: active ? Math.round(-76 - Math.random() * 22) : -120,
      loss: active ? +(Math.random() * 0.9).toFixed(1) : 0,
      active,
      source: active ? (i % 28 < 14 ? 'Net' : 'RF') : null,
    });
  }
  return pts;
}

const state: HotspotState = {
  mode: 'sample',
  radioState: 'idle',
  active: null,
  health: {
    hostname: 'pi-star-home',
    callsign: 'W1AW-HS',
    dmrId: 310000101,
    rxFreqMhz: 438.8000,
    txFreqMhz: 438.8000,
    colorCode: 1,
    duplexMode: 'Simplex',
    modemFirmware: 'MMDVM_HS_Hat v1.5.2',
    softwareVersion: 'WPSD / Pi-Star 4.2',
    masterServer: 'BM 3102 (US)',
    localIp: '192.168.1.48',
    networkConnected: true,
    cpuTempC: 46.4,
    cpuLoad: 0.19,
    memoryPct: 31,
    diskPct: 24,
    uptimeSec: 1234820,
    lastUpdated: Date.now(),
  },
  recentCalls: createSeedCalls(),
  telemetry: createSeedTelemetry(),
  lastIngestAt: null,
  ingestCount: 0,
};

function pushTelemetry(point: TelemetryPoint): void {
  state.telemetry.push(point);
  if (state.telemetry.length > MAX_TELEMETRY_POINTS) {
    state.telemetry.shift();
  }
  broadcast({ type: 'telemetry', payload: { point } });
}

function isRealCallRecord(record: CallRecord): boolean {
  return (
    Boolean(record && typeof record.id === 'string' && typeof record.callsign === 'string') &&
    !record.id.startsWith('seed-') &&
    !record.id.startsWith('sample-') &&
    !record.id.startsWith('test-')
  );
}

function loadPersistedCalls(): CallRecord[] {
  try {
    if (!fs.existsSync(CALL_LOG_PATH)) return [];
    const raw = fs.readFileSync(CALL_LOG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CallRecord => Boolean(item && typeof item === 'object') && isRealCallRecord(item as CallRecord))
      .slice(0, MAX_RECENT_CALLS);
  } catch (err) {
    console.warn(`Could not read saved call log (${CALL_LOG_PATH}):`, err instanceof Error ? err.message : err);
    return [];
  }
}

let saveCallsTimer: NodeJS.Timeout | null = null;
function flushPersistedCalls(): void {
  saveCallsTimer = null;
  try {
    const dir = path.dirname(CALL_LOG_PATH);
    fs.mkdirSync(dir, { recursive: true });
    const realCalls = state.recentCalls.filter(isRealCallRecord).slice(0, MAX_RECENT_CALLS);
    const tmpPath = `${CALL_LOG_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(realCalls, null, 2), 'utf8');
    fs.renameSync(tmpPath, CALL_LOG_PATH);
  } catch (err) {
    console.warn(`Could not save call log (${CALL_LOG_PATH}):`, err instanceof Error ? err.message : err);
  }
}

function scheduleSaveCalls(): void {
  if (saveCallsTimer) return;
  saveCallsTimer = setTimeout(flushPersistedCalls, 400);
}

function pushCallRecord(record: CallRecord): void {
  if (state.recentCalls.some((c) => c.id === record.id)) return;
  state.recentCalls.unshift(record);
  if (state.recentCalls.length > MAX_RECENT_CALLS) {
    state.recentCalls.length = MAX_RECENT_CALLS;
  }
  if (isRealCallRecord(record)) {
    scheduleSaveCalls();
  }
  broadcast({ type: 'call:end', payload: { record } });
}

// Express + HTTP + WebSocket Server
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(msg: ServerWsMessage): void {
  const raw = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(raw);
    }
  }
}

wss.on('connection', (socket) => {
  socket.send(JSON.stringify({ type: 'state:init', payload: state } satisfies ServerWsMessage));
});

// --- API Routes ---

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, mode: state.mode, wsClients: wss.clients.size });
});

app.get('/api/hotspot/state', (_req: Request, res: Response) => {
  res.json(state);
});

app.get('/api/hotspot/setup-info', (req: Request, res: Response) => {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  const baseUrl = (process.env.APP_URL || `${proto}://${host}`).replace(/\/+$/, '');
  const localLog = inspectLocalLogStatus();
  res.json({
    appUrl: baseUrl,
    lanUrls: getLanUrls(),
    ingestEndpoint: `${baseUrl}/api/hotspot/ingest`,
    ingestToken: ACTIVE_INGEST_TOKEN,
    ingestTokenFromEnv: Boolean(ENV_INGEST_TOKEN),
    hasBrandMeisterKey: Boolean(BRANDMEISTER_API_KEY),
    hasRadioIdToken: Boolean(RADIOID_API_TOKEN),
    lastIngestAt: state.lastIngestAt,
    ingestCount: state.ingestCount,
    wsClients: wss.clients.size,
    localLog,
    localDirectory: getLocalDirectoryStatus(),
  });
});

function clearSampleData(): void {
  state.active = null;
  state.radioState = 'idle';
  const existingReal = state.recentCalls.filter(isRealCallRecord);
  state.recentCalls = existingReal.length > 0 ? existingReal : loadPersistedCalls();
  state.telemetry = [];
}

app.post('/api/hotspot/mode', (req: Request, res: Response) => {
  const requested = req.body?.mode;
  if (requested !== 'sample' && requested !== 'bridge' && requested !== 'local') {
    res.status(400).json({ error: 'Mode must be "sample", "bridge", or "local".' });
    return;
  }
  const wasSample = state.mode === 'sample';
  state.mode = requested as FeedMode;
  if (state.mode !== 'sample') {
    if (wasSample) {
      clearSampleData();
    } else {
      state.active = null;
      state.radioState = 'idle';
    }
  }
  if (state.mode === 'local') {
    resetLocalTailToEnd();
    applyLocalIniAndHealth();
  }
  broadcast({ type: 'mode:changed', payload: { mode: state.mode } });
  broadcast({ type: 'state:init', payload: state });
  res.json({ ok: true, mode: state.mode });
});

// Real authenticated ingestion endpoint for Pi-Star / WPSD Python forwarder
app.post('/api/hotspot/ingest', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (!allowRate(`ingest:${ip}`, 180, 60_000)) {
    res.status(429).json({ error: 'Rate limit exceeded.' });
    return;
  }
  if (!timingSafeBearerMatch(req.headers.authorization, ACTIVE_INGEST_TOKEN)) {
    res.status(401).json({ error: 'Unauthorized ingest token.' });
    return;
  }

  const body = req.body || {};
  const eventType = sanitizeText(body.type, 24);
  const now = Date.now();

  // Switch cleanly into bridge mode once real hardware sends events
  if (state.mode !== 'bridge') {
    if (state.mode === 'sample') {
      clearSampleData();
    }
    state.mode = 'bridge';
    broadcast({ type: 'mode:changed', payload: { mode: 'bridge' } });
    broadcast({ type: 'state:init', payload: state });
  }
  state.lastIngestAt = now;
  state.ingestCount += 1;

  if (eventType === 'health' && body.health && typeof body.health === 'object') {
    const h = body.health as Record<string, unknown>;
    state.health = {
      ...state.health,
      hostname: sanitizeText(h.hostname, 40) || state.health.hostname,
      callsign: sanitizeText(h.callsign, 12).toUpperCase() || state.health.callsign,
      dmrId: Math.round(clampNumber(h.dmrId, 1, 999999999, state.health.dmrId)),
      rxFreqMhz: clampNumber(h.rxFreqMhz, 136, 950, state.health.rxFreqMhz),
      txFreqMhz: clampNumber(h.txFreqMhz, 136, 950, state.health.txFreqMhz),
      colorCode: Math.round(clampNumber(h.colorCode, 0, 15, state.health.colorCode)),
      duplexMode: h.duplexMode === 'Duplex' ? 'Duplex' : state.health.duplexMode,
      modemFirmware: sanitizeText(h.modemFirmware, 48) || state.health.modemFirmware,
      softwareVersion: sanitizeText(h.softwareVersion, 48) || state.health.softwareVersion,
      masterServer: sanitizeText(h.masterServer, 48) || state.health.masterServer,
      localIp: sanitizeText(h.localIp, 45) || state.health.localIp,
      networkConnected: typeof h.networkConnected === 'boolean' ? h.networkConnected : state.health.networkConnected,
      cpuTempC: clampNumber(h.cpuTempC, -20, 120, state.health.cpuTempC),
      cpuLoad: clampNumber(h.cpuLoad, 0, 32, state.health.cpuLoad),
      memoryPct: Math.round(clampNumber(h.memoryPct, 0, 100, state.health.memoryPct)),
      diskPct: Math.round(clampNumber(h.diskPct, 0, 100, state.health.diskPct)),
      uptimeSec: Math.round(clampNumber(h.uptimeSec, 0, 1e9, state.health.uptimeSec)),
      lastUpdated: now,
    };
    broadcast({
      type: 'health',
      payload: { health: state.health, lastIngestAt: state.lastIngestAt, ingestCount: state.ingestCount },
    });
    res.json({ ok: true });
    return;
  }

  if (eventType === 'call:start') {
    const callsign = sanitizeText(body.callsign, 12).toUpperCase();
    if (!CALLSIGN_RE.test(callsign)) {
      res.status(400).json({ error: 'Invalid callsign format.' });
      return;
    }
    const slot: TimeSlot = Number(body.slot) === 1 ? 1 : 2;
    const source: TrafficSource = body.source === 'RF' ? 'RF' : 'Net';
    const dest = normalizeCallTarget(body.talkgroup, body.target, body.callType);
    const cachedOp = getCachedOperator(callsign);
    const meta = formatOperatorMeta(callsign, cachedOp, 'Live Station');
    const active: ActiveTransmission = {
      id: sanitizeText(body.id, 64) || `live-${now}-${callsign}`,
      callsign,
      dmrId: Math.round(clampNumber(body.dmrId, 0, 999999999, meta.dmrId)),
      name: sanitizeText(body.name, 48) || meta.name,
      location: sanitizeText(body.location, 64) || meta.location,
      talkgroup: dest.talkgroup,
      talkgroupName: dest.talkgroupName,
      target: dest.target,
      callType: dest.callType,
      slot,
      source,
      startedAt: now,
      ber: clampNumber(body.ber, 0, 100, 0),
      rssi: body.rssi !== undefined && Number(body.rssi) < 0 ? clampNumber(body.rssi, -150, -10, 0) : 0,
      loss: clampNumber(body.loss, 0, 100, 0),
    };
    state.active = active;
    state.radioState = source === 'RF' ? 'tx' : 'rx';
    broadcast({ type: 'call:start', payload: { radioState: state.radioState, active } });
    pushTelemetry({ timestamp: now, ber: active.ber, rssi: active.rssi, loss: active.loss, active: true, source });
    if (!sanitizeText(body.name, 48) && !cachedOp) {
      enrichCallInBackground(callsign, 'Live Station');
    }
    res.json({ ok: true });
    return;
  }

  if (eventType === 'call:end') {
    const callsign = sanitizeText(body.callsign, 12).toUpperCase();
    if (!CALLSIGN_RE.test(callsign)) {
      res.status(400).json({ error: 'Invalid callsign format.' });
      return;
    }
    const slot: TimeSlot = Number(body.slot) === 1 ? 1 : 2;
    const source: TrafficSource = body.source === 'RF' ? 'RF' : 'Net';
    const activeMatch = state.active && state.active.callsign === callsign ? state.active : null;
    const dest = normalizeCallTarget(
      body.talkgroup,
      body.target,
      body.callType,
      activeMatch
        ? { talkgroup: activeMatch.talkgroup, target: activeMatch.target, callType: activeMatch.callType }
        : undefined,
    );
    const cachedOp = getCachedOperator(callsign);
    const meta = formatOperatorMeta(callsign, cachedOp, 'Live Station');
    const record: CallRecord = {
      id: sanitizeText(body.id, 64) || activeMatch?.id || `live-${now}-${callsign}`,
      timestamp: now,
      callsign,
      dmrId: Math.round(clampNumber(body.dmrId, 0, 999999999, activeMatch?.dmrId || meta.dmrId)),
      name: sanitizeText(body.name, 48) || (activeMatch && activeMatch.name !== callsign ? activeMatch.name : meta.name),
      location: sanitizeText(body.location, 64) || (activeMatch && activeMatch.location !== 'Live Station' ? activeMatch.location : meta.location),
      talkgroup: dest.talkgroup,
      talkgroupName: dest.talkgroupName,
      target: dest.target,
      callType: dest.callType,
      slot,
      source,
      durationSec: clampNumber(body.durationSec, 0.1, 3600, activeMatch ? (now - activeMatch.startedAt) / 1000 : 1.0),
      ber: clampNumber(body.ber, 0, 100, 0),
      rssi:
        body.rssi !== undefined &&
        Number(body.rssi) < 0 &&
        !(source === 'Net' && Number(body.rssi) === -108)
          ? clampNumber(body.rssi, -150, -10, 0)
          : 0,
      loss: clampNumber(body.loss, 0, 100, 0),
    };
    state.active = null;
    state.radioState = 'idle';
    pushCallRecord(record);
    broadcast({ type: 'health', payload: { health: state.health, lastIngestAt: state.lastIngestAt, ingestCount: state.ingestCount } });
    pushTelemetry({ timestamp: now, ber: record.ber, rssi: record.rssi, loss: record.loss, active: true, source: record.source });
    if (record.name === callsign && !cachedOp) {
      enrichCallInBackground(callsign, 'Live Station');
    }
    res.json({ ok: true });
    return;
  }

  res.status(400).json({ error: 'Unsupported event type. Expected "call:start", "call:end", or "health".' });
});

// Trigger a quick test packet from the UI to verify real-time WebSocket delivery
app.post('/api/hotspot/test-event', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (!allowRate(`test:${ip}`, 10, 60_000)) {
    res.status(429).json({ error: 'Too many test events.' });
    return;
  }
  const rawCall = sanitizeText(req.body?.callsign, 10).toUpperCase();
  const callsign = CALLSIGN_RE.test(rawCall) ? rawCall : 'W1TEST';
  const now = Date.now();
  const record: CallRecord = {
    id: `test-${now}`,
    timestamp: now,
    callsign,
    dmrId: 3100000,
    name: 'Loopback Test',
    location: 'Local Verification',
    talkgroup: 9990,
    talkgroupName: resolveTalkgroupName(9990),
    slot: 2,
    source: 'RF',
    durationSec: 2.8,
    ber: 0.42,
    rssi: -74,
    loss: 0,
  };
  pushCallRecord(record);
  pushTelemetry({ timestamp: now, ber: 0.42, rssi: -74, loss: 0, active: true, source: 'RF' });
  res.json({ ok: true, record });
});

// Strict SSRF-safe proxy to RadioID DMR user lookup API
app.get('/api/lookup/dmr', async (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (!allowRate(`lookup:${ip}`, 30, 60_000)) {
    res.status(429).json({ error: 'Lookup rate limit reached. Try again shortly.' });
    return;
  }
  const query = sanitizeText(req.query.q, 16).toUpperCase();
  const isId = NUMERIC_ID_RE.test(query);
  const isCall = CALLSIGN_RE.test(query);
  if (!isId && !isCall) {
    res.status(400).json({ error: 'Enter a valid DMR ID (4–10 digits) or callsign (3–10 alphanumeric).' });
    return;
  }

  if (csvLoadedCount > 0) {
    const localHit = isId ? csvById.get(Number(query)) : csvByCallsign.get(query);
    if (localHit) {
      res.json({ results: [localHit], cached: true, source: 'local-csv' });
      return;
    }
  }

  const cacheKey = `${isId ? 'id' : 'call'}:${query}`;
  const cached = radioIdCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    res.json({ results: cached.data, cached: true });
    return;
  }

  try {
    const param = isId ? `id=${encodeURIComponent(query)}` : `callsign=${encodeURIComponent(query)}`;
    const upstreamUrl = `https://radioid.net/api/dmr/user/?${param}`;
    const response = await fetch(upstreamUrl, {
      headers: buildRadioIdHeaders(),
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) {
      const msg = await formatRadioIdError(response);
      console.warn(`[RadioID lookup] ${msg}`);
      res.status(502).json({ error: msg });
      return;
    }
    const json = (await response.json()) as { results?: RadioIdUser[] };
    const results = Array.isArray(json.results) ? json.results.slice(0, 10) : [];
    radioIdCache.set(cacheKey, { expires: Date.now() + 15 * 60_000, data: results });
    res.json({ results, cached: false });
  } catch {
    res.status(502).json({ error: 'Could not reach RadioID directory right now.' });
  }
});

// Strict SSRF-safe proxy to BrandMeister API v2 device + static talkgroup lookup
app.get('/api/brandmeister/device', async (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (!allowRate(`bm:${ip}`, 20, 60_000)) {
    res.status(429).json({ error: 'Rate limit reached. Try again shortly.' });
    return;
  }
  const query = sanitizeText(req.query.q, 16).toUpperCase();
  const isId = NUMERIC_ID_RE.test(query);
  const isCall = CALLSIGN_RE.test(query);
  if (!isId && !isCall) {
    res.status(400).json({ error: 'Enter a valid BrandMeister device ID or callsign.' });
    return;
  }

  try {
    let deviceRaw: Record<string, unknown> | null = null;
    if (isId) {
      const r = await fetch(`https://api.brandmeister.network/v2/device/${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7000),
      });
      if (r.ok) {
        deviceRaw = (await r.json()) as Record<string, unknown>;
      }
    } else {
      const r = await fetch(`https://api.brandmeister.network/v2/device/byCall?callsign=${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7000),
      });
      if (r.ok) {
        const list = await r.json();
        deviceRaw = Array.isArray(list) ? (list[0] as Record<string, unknown>) || null : (list as Record<string, unknown>);
      }
    }

    if (!deviceRaw || !deviceRaw.id) {
      res.status(404).json({ error: `No BrandMeister device found for "${query}".` });
      return;
    }

    const deviceId = Number(deviceRaw.id);
    const bmReadHeaders: Record<string, string> = { Accept: 'application/json' };
    if (BRANDMEISTER_API_KEY) {
      bmReadHeaders.Authorization = `Bearer ${BRANDMEISTER_API_KEY}`;
    }

    const toBmSlot = (val: unknown): BmSlot => {
      const n = Number(val);
      return n === 1 ? 1 : n === 2 ? 2 : 0;
    };

    const tgMap = new Map<string, BrandMeisterDevice['talkgroups'][number]>();
    const addTg = (tgRaw: unknown, slotRaw: unknown, type: 'static' | 'dynamic') => {
      const tgNum = Number(tgRaw);
      if (!Number.isInteger(tgNum) || tgNum < 1 || tgNum > 16777215) return;
      const slot = toBmSlot(slotRaw);
      const key = `${tgNum}-${slot}`;
      const existing = tgMap.get(key);
      // Prefer "static" over "dynamic" if BrandMeister reports a talkgroup in both lists
      if (!existing || type === 'static') {
        tgMap.set(key, { talkgroup: tgNum, slot, type });
      }
    };

    if (Number.isInteger(deviceId) && deviceId > 0) {
      const encId = encodeURIComponent(String(deviceId));
      const [tgRes, profileRes] = await Promise.all([
        fetch(`https://api.brandmeister.network/v2/device/${encId}/talkgroup`, {
          headers: bmReadHeaders,
          signal: AbortSignal.timeout(7000),
        }).catch(() => null),
        fetch(`https://api.brandmeister.network/v2/device/${encId}/profile`, {
          headers: bmReadHeaders,
          signal: AbortSignal.timeout(7000),
        }).catch(() => null),
      ]);

      if (tgRes && tgRes.ok) {
        const tgJson = await tgRes.json();
        if (Array.isArray(tgJson)) {
          for (const item of tgJson.slice(0, 60)) {
            if (!item || typeof item !== 'object') continue;
            const t = item as Record<string, unknown>;
            addTg(t.talkgroup ?? t.group ?? t.id, t.slot, t.type === 'dynamic' ? 'dynamic' : 'static');
          }
        }
      }

      if (profileRes && profileRes.ok) {
        const prof = (await profileRes.json()) as Record<string, unknown>;
        if (Array.isArray(prof.staticSubscriptions)) {
          for (const item of prof.staticSubscriptions.slice(0, 60)) {
            if (item && typeof item === 'object') {
              const t = item as Record<string, unknown>;
              addTg(t.talkgroup ?? t.group ?? t.id, t.slot, 'static');
            }
          }
        }
        if (Array.isArray(prof.timedSubscriptions)) {
          for (const item of prof.timedSubscriptions.slice(0, 60)) {
            if (item && typeof item === 'object') {
              const t = item as Record<string, unknown>;
              addTg(t.talkgroup ?? t.group ?? t.id, t.slot, 'static');
            }
          }
        }
        if (Array.isArray(prof.dynamicSubscriptions)) {
          for (const item of prof.dynamicSubscriptions.slice(0, 60)) {
            if (item && typeof item === 'object') {
              const t = item as Record<string, unknown>;
              addTg(t.talkgroup ?? t.group ?? t.id, t.slot, 'dynamic');
            }
          }
        }
        if (prof.autoStatic && typeof prof.autoStatic === 'object' && !Array.isArray(prof.autoStatic)) {
          const a = prof.autoStatic as Record<string, unknown>;
          addTg(a.talkgroup ?? a.group ?? a.id, a.slot ?? 0, 'dynamic');
        } else if (Array.isArray(prof.autoStatic)) {
          for (const item of prof.autoStatic.slice(0, 10)) {
            if (item && typeof item === 'object') {
              const a = item as Record<string, unknown>;
              addTg(a.talkgroup ?? a.group ?? a.id, a.slot ?? 0, 'dynamic');
            } else if (typeof item === 'number' || typeof item === 'string') {
              addTg(item, 0, 'dynamic');
            }
          }
        } else if (typeof prof.autoStatic === 'number' || typeof prof.autoStatic === 'string') {
          addTg(prof.autoStatic, 0, 'dynamic');
        }
      }
    }

    const talkgroups = Array.from(tgMap.values()).slice(0, 60);

    const result: BrandMeisterDevice = {
      id: deviceId,
      callsign: String(deviceRaw.callsign ?? query),
      hardware: typeof deviceRaw.hardware === 'string' ? deviceRaw.hardware : typeof deviceRaw.constructor === 'string' ? deviceRaw.constructor : undefined,
      firmware: typeof deviceRaw.firmware === 'string' ? deviceRaw.firmware : typeof deviceRaw.model === 'string' ? deviceRaw.model : undefined,
      tx: typeof deviceRaw.tx === 'string' || typeof deviceRaw.tx === 'number' ? String(deviceRaw.tx) : undefined,
      rx: typeof deviceRaw.rx === 'string' || typeof deviceRaw.rx === 'number' ? String(deviceRaw.rx) : undefined,
      colorcode: typeof deviceRaw.colorcode === 'number' ? deviceRaw.colorcode : undefined,
      last_seen: typeof deviceRaw.last_seen === 'string' ? deviceRaw.last_seen : undefined,
      description: typeof deviceRaw.description === 'string' ? deviceRaw.description : typeof deviceRaw.name === 'string' ? deviceRaw.name : undefined,
      status: typeof deviceRaw.status === 'number' ? deviceRaw.status : undefined,
      master: typeof deviceRaw.lastKnownMaster === 'number' ? deviceRaw.lastKnownMaster : undefined,
      talkgroups,
    };

    res.json({ device: result });
  } catch {
    res.status(502).json({ error: 'Could not reach BrandMeister API v2.' });
  }
});

async function formatBrandMeisterError(upstream: globalThis.Response): Promise<string> {
  let detail = '';
  try {
    const text = await upstream.text();
    if ((upstream.headers.get('content-type') || '').includes('application/json')) {
      const parsed = JSON.parse(text) as { message?: unknown; error?: unknown; detail?: unknown };
      detail = sanitizeText(parsed.message || parsed.error || parsed.detail, 140);
    } else if (text.trim()) {
      detail = sanitizeText(text.replace(/<[^>]+>/g, ' '), 120);
    }
  } catch {
    // Ignore unreadable body
  }
  return detail
    ? `BrandMeister returned status ${upstream.status}: ${detail}`
    : `BrandMeister returned status ${upstream.status}.`;
}

// Optional BrandMeister static talkgroup management (only active when BRANDMEISTER_API_KEY env var is configured)
app.post('/api/brandmeister/talkgroup', async (req: Request, res: Response) => {
  if (!BRANDMEISTER_API_KEY) {
    res.status(503).json({ error: 'BRANDMEISTER_API_KEY is not configured on the server.' });
    return;
  }
  const deviceId = String(req.body?.deviceId ?? '');
  const group = Number(req.body?.talkgroup);
  const rawSlot = Number(req.body?.slot);
  const slot: BmSlot = rawSlot === 1 ? 1 : rawSlot === 2 ? 2 : 0;
  if (!NUMERIC_ID_RE.test(deviceId) || !Number.isInteger(group) || group < 1 || group > 16777215) {
    res.status(400).json({ error: 'Invalid deviceId or talkgroup number.' });
    return;
  }
  try {
    const upstream = await fetch(`https://api.brandmeister.network/v2/device/${encodeURIComponent(deviceId)}/talkgroup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${BRANDMEISTER_API_KEY}`,
      },
      body: JSON.stringify({ group, slot }),
      signal: AbortSignal.timeout(7000),
    });
    if (!upstream.ok) {
      res.status(502).json({ error: await formatBrandMeisterError(upstream) });
      return;
    }
    res.json({ ok: true });
  } catch {
    res.status(502).json({ error: 'Failed to contact BrandMeister API v2.' });
  }
});

app.delete('/api/brandmeister/talkgroup/:deviceId/:slot/:group', async (req: Request, res: Response) => {
  if (!BRANDMEISTER_API_KEY) {
    res.status(503).json({ error: 'BRANDMEISTER_API_KEY is not configured on the server.' });
    return;
  }
  const deviceId = String(req.params.deviceId ?? '');
  const rawSlot = Number(req.params.slot);
  const slot: BmSlot = rawSlot === 1 ? 1 : rawSlot === 2 ? 2 : 0;
  const group = Number(req.params.group);
  if (!NUMERIC_ID_RE.test(deviceId) || !Number.isInteger(group) || group < 1 || group > 16777215) {
    res.status(400).json({ error: 'Invalid parameters.' });
    return;
  }
  try {
    const upstream = await fetch(
      `https://api.brandmeister.network/v2/device/${encodeURIComponent(deviceId)}/talkgroup/${slot}/${group}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${BRANDMEISTER_API_KEY}` },
        signal: AbortSignal.timeout(7000),
      },
    );
    if (!upstream.ok) {
      res.status(502).json({ error: await formatBrandMeisterError(upstream) });
      return;
    }
    res.json({ ok: true });
  } catch {
    res.status(502).json({ error: 'Failed to contact BrandMeister API v2.' });
  }
});

// Drop dynamic talkgroups or active QSO call route on BrandMeister API v2
app.post('/api/brandmeister/drop', async (req: Request, res: Response) => {
  if (!BRANDMEISTER_API_KEY) {
    res.status(503).json({ error: 'BRANDMEISTER_API_KEY is not configured on the server.' });
    return;
  }
  const deviceId = String(req.body?.deviceId ?? '');
  const rawSlot = Number(req.body?.slot);
  const action = req.body?.action;
  if (
    !NUMERIC_ID_RE.test(deviceId) ||
    !Number.isInteger(rawSlot) ||
    rawSlot < 0 ||
    rawSlot > 2 ||
    (action !== 'dropDynamicGroups' && action !== 'dropCallRoute')
  ) {
    res.status(400).json({ error: 'Invalid deviceId, slot (0–2), or action.' });
    return;
  }
  try {
    const upstream = await fetch(
      `https://api.brandmeister.network/v2/device/${encodeURIComponent(deviceId)}/action/${action}/${rawSlot}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${BRANDMEISTER_API_KEY}` },
        signal: AbortSignal.timeout(7000),
      },
    );
    if (!upstream.ok) {
      res.status(502).json({ error: await formatBrandMeisterError(upstream) });
      return;
    }
    res.json({ ok: true });
  } catch {
    res.status(502).json({ error: 'Failed to contact BrandMeister API v2.' });
  }
});

// --- Server-Side Sample Feed Loop (only runs while mode === 'sample') ---
let sampleIndex = 0;
let sampleCallEndAt = 0;
let sampleNextCallAt = Date.now() + 2500;

setInterval(() => {
  const now = Date.now();
  if (state.mode !== 'sample') {
    const bridgeLive =
      state.mode === 'bridge' &&
      Boolean(state.active || (state.lastIngestAt && now - state.lastIngestAt <= 35_000));
    const localLive = state.mode === 'local' && Boolean(state.active || localLogFile);
    if (bridgeLive || localLive) {
      if (state.active) {
        pushTelemetry({
          timestamp: now,
          ber: state.active.ber,
          rssi: state.active.rssi,
          loss: state.active.loss,
          active: true,
          source: state.active.source,
        });
      } else {
        pushTelemetry({ timestamp: now, ber: 0, rssi: 0, loss: 0, active: false, source: null });
      }
    }
    return;
  }
  state.health.uptimeSec += 1;

  // Drift Raspberry Pi temperature/load gently
  if (now % 5000 < 1000) {
    const activeHeat = state.active ? 0.6 : -0.25;
    state.health.cpuTempC = +clampNumber(state.health.cpuTempC + activeHeat + (Math.random() - 0.5) * 0.4, 41.0, 62.5, 46.5).toFixed(1);
    state.health.cpuLoad = +clampNumber(state.health.cpuLoad + (Math.random() - 0.5) * 0.06, 0.08, 0.72, 0.19).toFixed(2);
    state.health.lastUpdated = now;
    broadcast({
      type: 'health',
      payload: { health: state.health, lastIngestAt: state.lastIngestAt, ingestCount: state.ingestCount },
    });
  }

  if (state.active) {
    if (now >= sampleCallEndAt) {
      const done = state.active;
      const record: CallRecord = {
        id: done.id,
        timestamp: now,
        callsign: done.callsign,
        dmrId: done.dmrId,
        name: done.name,
        location: done.location,
        talkgroup: done.talkgroup,
        talkgroupName: done.talkgroupName,
        slot: done.slot,
        source: done.source,
        durationSec: +Math.max(1.2, (now - done.startedAt) / 1000).toFixed(1),
        ber: done.ber,
        rssi: done.rssi,
        loss: done.loss,
      };
      state.active = null;
      state.radioState = 'idle';
      sampleNextCallAt = now + 3000 + Math.floor(Math.random() * 5500);
      pushCallRecord(record);
      pushTelemetry({ timestamp: now, ber: 0, rssi: -120, loss: 0, active: false, source: null });
    } else {
      const jitterBer = state.active.source === 'RF' ? 0.45 : 0.12;
      state.active.ber = +clampNumber(state.active.ber + (Math.random() - 0.5) * jitterBer, 0.02, 4.8, 0.25).toFixed(2);
      state.active.rssi = Math.round(clampNumber(state.active.rssi + (Math.random() - 0.5) * 6, -124, -56, -84));
      state.active.loss = +clampNumber(state.active.loss + (Math.random() - 0.5) * 0.2, 0, 3.2, 0).toFixed(1);
      broadcast({ type: 'call:update', payload: { active: state.active } });
      pushTelemetry({
        timestamp: now,
        ber: state.active.ber,
        rssi: state.active.rssi,
        loss: state.active.loss,
        active: true,
        source: state.active.source,
      });
    }
    return;
  }

  pushTelemetry({ timestamp: now, ber: 0, rssi: -120, loss: 0, active: false, source: null });

  if (now >= sampleNextCallAt) {
    const station = SAMPLE_STATIONS[sampleIndex % SAMPLE_STATIONS.length];
    sampleIndex += 1;
    const source: TrafficSource = Math.random() < 0.26 ? 'RF' : 'Net';
    const active: ActiveTransmission = {
      id: `sample-${now}-${sampleIndex}`,
      callsign: station.callsign,
      dmrId: station.dmrId,
      name: station.name,
      location: station.location,
      talkgroup: station.tg,
      talkgroupName: resolveTalkgroupName(station.tg),
      slot: station.slot,
      source,
      startedAt: now,
      ber: source === 'RF' ? +(0.35 + Math.random() * 1.1).toFixed(2) : +(0.05 + Math.random() * 0.22).toFixed(2),
      rssi: source === 'RF' ? Math.round(-66 - Math.random() * 20) : Math.round(-104 - Math.random() * 14),
      loss: +(Math.random() * 0.5).toFixed(1),
    };
    state.active = active;
    state.radioState = source === 'RF' ? 'tx' : 'rx';
    sampleCallEndAt = now + 5000 + Math.floor(Math.random() * 9000);
    broadcast({ type: 'call:start', payload: { radioState: state.radioState, active } });
  }
}, 1000);

// --- Read-Only Local Pi-Star / WPSD MMDVM Log Watcher (used when mode === 'local') ---
const MMDVM_LOG_NAME_RE = /^MMDVM-\d{4}-\d{2}-\d{2}\.log$/;
const LOCAL_START_RE = /DMR Slot ([12]), received (RF|network) (?:voice header|late entry) from ([A-Z0-9]+) to (TG )?([A-Z0-9]+)/;
const LOCAL_END_RE = /DMR Slot ([12]), received (RF|network) (?:end of voice transmission|transmission lost)(?: from ([A-Z0-9]+) to (TG )?([A-Z0-9]+))?,?\s*([\d.]+) seconds(?:,\s*([\d.]+)% packet loss)?(?:,\s*BER:\s*([\d.]+)%?)?(?:,\s*RSSI:\s*(-?\d+)\/(-?\d+)\/(-?\d+)\s*dBm)?/;
const LOCAL_WATCHDOG_RE = /DMR Slot ([12]), (RF|network) watchdog has expired,\s*([\d.]+) seconds(?:,\s*([\d.]+)% packet loss)?(?:,\s*BER:\s*([\d.]+)%?)?/;

let localLogFile: string | null = null;
let localByteOffset = 0;
let localRemainder = '';
const localActiveBySlot = new Map<TimeSlot, { callsign: string; source: TrafficSource; talkgroup: number; target: string; callType: 'group' | 'private'; startedAt: number }>();

function getLanUrls(): string[] {
  const urls: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        urls.push(`http://${entry.address}:${PORT}`);
      }
    }
  }
  return Array.from(new Set(urls));
}

function findLatestLocalLog(): { file: string | null; error: string | null } {
  try {
    if (!fs.existsSync(MMDVM_LOG_DIR)) {
      return { file: null, error: `Log directory not found: ${MMDVM_LOG_DIR}` };
    }
    const entries = fs.readdirSync(MMDVM_LOG_DIR);
    const matches = entries.filter((name) => MMDVM_LOG_NAME_RE.test(name)).sort();
    if (matches.length === 0) {
      return { file: null, error: `No MMDVM-YYYY-MM-DD.log files found in ${MMDVM_LOG_DIR}` };
    }
    const candidate = path.resolve(MMDVM_LOG_DIR, matches[matches.length - 1]);
    if (!candidate.startsWith(MMDVM_LOG_DIR + path.sep)) {
      return { file: null, error: 'Resolved log path outside configured log directory.' };
    }
    return { file: candidate, error: null };
  } catch {
    return { file: null, error: `Unable to read log directory: ${MMDVM_LOG_DIR}` };
  }
}

function inspectLocalLogStatus(): LocalLogStatus {
  const { file, error } = findLatestLocalLog();
  return {
    available: Boolean(file),
    logDir: MMDVM_LOG_DIR,
    iniPath: MMDVM_INI_PATH,
    activeLogFile: file,
    error,
  };
}

function readLocalIniMeta(): Partial<HardwareHealth> {
  const meta: Partial<HardwareHealth> = {};
  try {
    if (!fs.existsSync(MMDVM_INI_PATH)) return meta;
    const raw = fs.readFileSync(MMDVM_INI_PATH, 'utf8');
    let section = '';
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      if (line.startsWith('[') && line.endsWith(']')) {
        section = line.slice(1, -1).trim();
        continue;
      }
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      if (section === 'General') {
        if (key === 'Callsign' && val) meta.callsign = val.slice(0, 12).toUpperCase();
        if (key === 'Id' && /^\d+$/.test(val)) meta.dmrId = Number(val);
      } else if (section === 'Info') {
        if (key === 'RXFrequency' && /^\d+$/.test(val)) meta.rxFreqMhz = +(Number(val) / 1_000_000).toFixed(4);
        if (key === 'TXFrequency' && /^\d+$/.test(val)) meta.txFreqMhz = +(Number(val) / 1_000_000).toFixed(4);
      } else if (section === 'DMR') {
        if (key === 'ColorCode' && /^\d+$/.test(val)) meta.colorCode = Number(val);
      }
    }
    if (meta.rxFreqMhz && meta.txFreqMhz) {
      meta.duplexMode = meta.rxFreqMhz === meta.txFreqMhz ? 'Simplex' : 'Duplex';
    }
  } catch {
    // Ignore unreadable INI file
  }
  return meta;
}

function readLocalSystemHealth(): Partial<HardwareHealth> {
  const patch: Partial<HardwareHealth> = {
    hostname: os.hostname(),
    cpuLoad: +os.loadavg()[0].toFixed(2),
    uptimeSec: Math.round(os.uptime()),
  };
  const lan = getLanUrls();
  if (lan.length > 0) {
    try {
      patch.localIp = new URL(lan[0]).hostname;
    } catch {
      // Ignore parse errors
    }
  }
  try {
    const total = os.totalmem();
    const free = os.freemem();
    if (total > 0) patch.memoryPct = Math.round(((total - free) / total) * 100);
  } catch {
    // Ignore
  }
  try {
    if (fs.existsSync('/sys/class/thermal/thermal_zone0/temp')) {
      const millideg = Number(fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf8').trim());
      if (Number.isFinite(millideg)) patch.cpuTempC = +(millideg / 1000).toFixed(1);
    }
  } catch {
    // Not available on non-Linux hosts
  }
  return patch;
}

function applyLocalIniAndHealth(): void {
  const now = Date.now();
  const iniMeta = readLocalIniMeta();
  const sysHealth = readLocalSystemHealth();
  state.health = {
    ...state.health,
    ...sysHealth,
    ...iniMeta,
    softwareVersion: 'Hotspot Watch Local',
    lastUpdated: now,
  };
  broadcast({
    type: 'health',
    payload: { health: state.health, lastIngestAt: state.lastIngestAt, ingestCount: state.ingestCount },
  });
}

function resetLocalTailToEnd(): void {
  const { file } = findLatestLocalLog();
  localLogFile = file;
  localRemainder = '';
  localActiveBySlot.clear();
  if (file) {
    try {
      localByteOffset = fs.statSync(file).size;
    } catch {
      localByteOffset = 0;
    }
  } else {
    localByteOffset = 0;
  }
}

function processLocalMmdvmLine(line: string): void {
  const now = Date.now();
  const startMatch = LOCAL_START_RE.exec(line);
  if (startMatch) {
    const slot: TimeSlot = startMatch[1] === '1' ? 1 : 2;
    const source: TrafficSource = startMatch[2] === 'RF' ? 'RF' : 'Net';
    const callsign = sanitizeText(startMatch[3], 12).toUpperCase();
    const isTg = Boolean(startMatch[4]);
    const destRaw = sanitizeText(startMatch[5], 16).toUpperCase();
    if (!CALLSIGN_RE.test(callsign)) return;
    const dest = normalizeCallTarget(
      isTg || /^\d+$/.test(destRaw) ? Number(destRaw) : 0,
      isTg ? `TG ${destRaw}` : destRaw,
      isTg ? 'group' : 'private',
    );
    localActiveBySlot.set(slot, {
      callsign,
      source,
      talkgroup: dest.talkgroup,
      target: dest.target,
      callType: dest.callType,
      startedAt: now,
    });
    state.lastIngestAt = now;
    state.ingestCount += 1;
    const cachedOp = getCachedOperator(callsign);
    const meta = formatOperatorMeta(callsign, cachedOp, 'Local MMDVM Log');
    const active: ActiveTransmission = {
      id: `local-${now}-${callsign}`,
      callsign,
      dmrId: meta.dmrId,
      name: meta.name,
      location: meta.location,
      talkgroup: dest.talkgroup,
      talkgroupName: dest.talkgroupName,
      target: dest.target,
      callType: dest.callType,
      slot,
      source,
      startedAt: now,
      ber: 0,
      rssi: 0,
      loss: 0,
    };
    state.active = active;
    state.radioState = source === 'RF' ? 'tx' : 'rx';
    broadcast({ type: 'call:start', payload: { radioState: state.radioState, active } });
    pushTelemetry({ timestamp: now, ber: active.ber, rssi: active.rssi, loss: active.loss, active: true, source });
    if (!cachedOp) {
      enrichCallInBackground(callsign, 'Local MMDVM Log');
    }
    return;
  }

  const endMatch = LOCAL_END_RE.exec(line);
  if (endMatch) {
    const slot: TimeSlot = endMatch[1] === '1' ? 1 : 2;
    const source: TrafficSource = endMatch[2] === 'RF' ? 'RF' : 'Net';
    const prev = localActiveBySlot.get(slot);
    localActiveBySlot.delete(slot);
    const callsign = sanitizeText(endMatch[3] || prev?.callsign || '', 12).toUpperCase();
    if (!CALLSIGN_RE.test(callsign)) return;
    const hasEndDest = Boolean(endMatch[5]);
    const isTg = Boolean(endMatch[4]);
    const destRaw = sanitizeText(endMatch[5] || '', 16).toUpperCase();
    const dest = hasEndDest
      ? normalizeCallTarget(
          isTg || /^\d+$/.test(destRaw) ? Number(destRaw) : 0,
          isTg ? `TG ${destRaw}` : destRaw,
          isTg ? 'group' : 'private',
        )
      : normalizeCallTarget(prev?.talkgroup, prev?.target, prev?.callType);
    const durationSec = clampNumber(Number(endMatch[6]), 0.1, 3600, 1.0);
    const loss = clampNumber(endMatch[7] ? Number(endMatch[7]) : 0, 0, 100, 0);
    const ber = clampNumber(endMatch[8] ? Number(endMatch[8]) : 0, 0, 100, 0);
    const rssi = endMatch[11] ? clampNumber(Number(endMatch[11]), -150, -10, 0) : 0;
    state.lastIngestAt = now;
    state.ingestCount += 1;
    state.active = null;
    state.radioState = 'idle';
    const cachedOp = getCachedOperator(callsign);
    const meta = formatOperatorMeta(callsign, cachedOp, 'Local MMDVM Log');
    const record: CallRecord = {
      id: `local-${now}-${callsign}-${slot}`,
      timestamp: now,
      callsign,
      dmrId: meta.dmrId,
      name: meta.name,
      location: meta.location,
      talkgroup: dest.talkgroup,
      talkgroupName: dest.talkgroupName,
      target: dest.target,
      callType: dest.callType,
      slot,
      source,
      durationSec,
      ber,
      rssi,
      loss,
    };
    pushCallRecord(record);
    pushTelemetry({ timestamp: now, ber, rssi, loss, active: true, source });
    if (!cachedOp) {
      enrichCallInBackground(callsign, 'Local MMDVM Log');
    }
    return;
  }

  const wdMatch = LOCAL_WATCHDOG_RE.exec(line);
  if (wdMatch) {
    const slot: TimeSlot = wdMatch[1] === '1' ? 1 : 2;
    const source: TrafficSource = wdMatch[2] === 'RF' ? 'RF' : 'Net';
    const prev = localActiveBySlot.get(slot);
    localActiveBySlot.delete(slot);
    if (!prev) return;
    const durationSec = clampNumber(Number(wdMatch[3]), 0.1, 3600, 1.0);
    const loss = clampNumber(wdMatch[4] ? Number(wdMatch[4]) : 0, 0, 100, 0);
    const ber = clampNumber(wdMatch[5] ? Number(wdMatch[5]) : 0, 0, 100, 0);
    state.lastIngestAt = now;
    state.ingestCount += 1;
    state.active = null;
    state.radioState = 'idle';
    pushCallRecord({
      id: `local-wd-${now}-${prev.callsign}-${slot}`,
      timestamp: now,
      callsign: prev.callsign,
      dmrId: 0,
      name: prev.callsign,
      location: 'Local MMDVM Log',
      talkgroup: prev.talkgroup,
      talkgroupName: prev.callType === 'private' && prev.talkgroup === 0 ? 'Private call' : resolveTalkgroupName(prev.talkgroup),
      target: prev.target,
      callType: prev.callType,
      slot,
      source,
      durationSec,
      ber,
      rssi: 0,
      loss,
    });
    pushTelemetry({ timestamp: now, ber, rssi: 0, loss, active: false, source: null });
  }
}

let lastLocalHealthTick = 0;
let lastLocalRotateCheck = 0;

function pollLocalLogTick(): void {
  if (state.mode !== 'local') return;
  const now = Date.now();
  if (now - lastLocalHealthTick >= 10_000) {
    applyLocalIniAndHealth();
    lastLocalHealthTick = now;
  }
  if (!localLogFile || now - lastLocalRotateCheck >= 10_000) {
    const { file } = findLatestLocalLog();
    if (file && file !== localLogFile) {
      const wasUninitialized = localLogFile === null;
      localLogFile = file;
      localRemainder = '';
      localByteOffset = wasUninitialized ? fs.statSync(file).size : 0;
    }
    lastLocalRotateCheck = now;
  }
  if (!localLogFile) return;

  try {
    const stat = fs.statSync(localLogFile);
    if (stat.size < localByteOffset) {
      localByteOffset = 0;
      localRemainder = '';
    }
    if (stat.size > localByteOffset) {
      const bytesToRead = Math.min(stat.size - localByteOffset, 64 * 1024);
      const buf = Buffer.alloc(bytesToRead);
      const fd = fs.openSync(localLogFile, 'r');
      try {
        const read = fs.readSync(fd, buf, 0, bytesToRead, localByteOffset);
        localByteOffset += read;
        const text = localRemainder + buf.subarray(0, read).toString('utf8');
        const lines = text.split(/\r?\n/);
        localRemainder = lines.pop() ?? '';
        for (const line of lines) {
          if (line) processLocalMmdvmLine(line);
        }
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    // Wait for next poll cycle if log rotates mid-read
  }
}

setInterval(pollLocalLogTick, 500);

// Auto-select startup mode based on env or presence of real Pi-Star logs on disk
const startupLocal = inspectLocalLogStatus();
if (ENV_HOTSPOT_MODE === 'local' || (!ENV_HOTSPOT_MODE && startupLocal.available)) {
  state.mode = 'local';
  state.active = null;
  state.radioState = 'idle';
  state.recentCalls = loadPersistedCalls();
  state.telemetry = [];
  resetLocalTailToEnd();
  applyLocalIniAndHealth();
} else if (ENV_HOTSPOT_MODE === 'bridge') {
  state.mode = 'bridge';
  state.active = null;
  state.radioState = 'idle';
  state.recentCalls = loadPersistedCalls();
  state.telemetry = [];
}

async function start() {
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  server.listen(PORT, HOST_BIND, () => {
    console.log(`Hotspot Watch server listening on http://localhost:${PORT} (mode: ${state.mode})`);
    const lan = getLanUrls();
    if (lan.length > 0) {
      console.log(`Home LAN access: ${lan.join(', ')}`);
    }
    if (state.mode === 'local') {
      console.log(`Local MMDVM log dir: ${MMDVM_LOG_DIR} (${startupLocal.activeLogFile || startupLocal.error || 'waiting'})`);
    }
    if (!ENV_INGEST_TOKEN) {
      console.log('Generated ephemeral HOTSPOT_INGEST_TOKEN for this session (set env var to persist).');
    }
    void ensureLocalCsvLoaded(true);
    setInterval(() => void ensureLocalCsvLoaded(false), 60_000);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
