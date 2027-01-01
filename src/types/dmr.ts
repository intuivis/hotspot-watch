export type FeedMode = 'sample' | 'bridge' | 'local';
export type TrafficSource = 'RF' | 'Net';
export type TimeSlot = 1 | 2;
export type BmSlot = 0 | 1 | 2;
export type RadioState = 'idle' | 'rx' | 'tx';
export type TempUnit = 'C' | 'F';
export type AppView = 'overview' | 'traffic' | 'talkgroups' | 'setup';

export interface ActiveTransmission {
  id: string;
  callsign: string;
  dmrId: number;
  name: string;
  location: string;
  talkgroup: number;
  talkgroupName: string;
  target?: string;
  callType?: 'group' | 'private';
  slot: TimeSlot;
  source: TrafficSource;
  startedAt: number;
  ber: number;
  rssi: number;
  loss: number;
}

export interface CallRecord {
  id: string;
  timestamp: number;
  callsign: string;
  dmrId: number;
  name: string;
  location: string;
  talkgroup: number;
  talkgroupName: string;
  target?: string;
  callType?: 'group' | 'private';
  slot: TimeSlot;
  source: TrafficSource;
  durationSec: number;
  ber: number;
  rssi: number;
  loss: number;
}

export interface TelemetryPoint {
  timestamp: number;
  ber: number;
  rssi: number;
  loss: number;
  active: boolean;
  source: TrafficSource | null;
}

export interface HardwareHealth {
  hostname: string;
  callsign: string;
  dmrId: number;
  rxFreqMhz: number;
  txFreqMhz: number;
  colorCode: number;
  duplexMode: 'Simplex' | 'Duplex';
  modemFirmware: string;
  softwareVersion: string;
  masterServer: string;
  localIp: string;
  networkConnected: boolean;
  cpuTempC: number;
  cpuLoad: number;
  memoryPct: number;
  diskPct: number;
  uptimeSec: number;
  lastUpdated: number;
}

export interface HotspotState {
  mode: FeedMode;
  radioState: RadioState;
  active: ActiveTransmission | null;
  health: HardwareHealth;
  recentCalls: CallRecord[];
  telemetry: TelemetryPoint[];
  lastIngestAt: number | null;
  ingestCount: number;
}

export interface TalkgroupEntry {
  talkgroup: number;
  name: string;
  slot: BmSlot;
  type: 'static' | 'dynamic' | 'favorite';
  region: string;
}

export interface RadioIdUser {
  id: number;
  callsign: string;
  fname: string;
  surname: string;
  city: string;
  state: string;
  country: string;
  remarks?: string;
}

export interface BrandMeisterDevice {
  id: number;
  callsign: string;
  hardware?: string;
  firmware?: string;
  tx?: string;
  rx?: string;
  colorcode?: number;
  last_seen?: string;
  pep?: number;
  agl?: number;
  description?: string;
  status?: number;
  master?: number;
  talkgroups: Array<{
    talkgroup: number;
    slot: BmSlot;
    type: 'static' | 'dynamic';
  }>;
}

export interface LocalLogStatus {
  available: boolean;
  logDir: string;
  iniPath: string;
  activeLogFile: string | null;
  error: string | null;
}

export interface LocalDirectoryStatus {
  available: boolean;
  path: string;
  count: number;
  updatedAt: number | null;
}

export interface SetupInfo {
  appUrl: string;
  lanUrls: string[];
  ingestEndpoint: string;
  ingestToken: string;
  ingestTokenFromEnv: boolean;
  hasBrandMeisterKey: boolean;
  hasRadioIdToken: boolean;
  lastIngestAt: number | null;
  ingestCount: number;
  wsClients: number;
  localLog: LocalLogStatus;
  localDirectory: LocalDirectoryStatus;
}

export interface UserPreferences {
  myCallsign: string;
  myDmrId: string;
  tempUnit: TempUnit;
  berAlertThreshold: number;
  audioCueEnabled: boolean;
  theme: 'dark' | 'light';
}

export type ServerWsMessage =
  | { type: 'state:init'; payload: HotspotState }
  | { type: 'mode:changed'; payload: { mode: FeedMode } }
  | { type: 'call:start'; payload: { radioState: RadioState; active: ActiveTransmission } }
  | { type: 'call:update'; payload: { active: ActiveTransmission } }
  | { type: 'call:end'; payload: { record: CallRecord } }
  | { type: 'telemetry'; payload: { point: TelemetryPoint } }
  | { type: 'health'; payload: { health: HardwareHealth; lastIngestAt: number | null; ingestCount: number } };
