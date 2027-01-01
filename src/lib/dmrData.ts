import { CallRecord, TalkgroupEntry, TempUnit } from '../types/dmr.ts';

export const TALKGROUP_NAMES: Record<number, { name: string; region: string }> = {
  91: { name: 'Worldwide', region: 'Global' },
  93: { name: 'North America', region: 'Regional' },
  3100: { name: 'USA Nationwide', region: 'USA' },
  3106: { name: 'California', region: 'US-West' },
  3107: { name: 'Colorado', region: 'US-West' },
  3112: { name: 'Florida', region: 'US-South' },
  3126: { name: 'Michigan', region: 'US-Midwest' },
  3136: { name: 'New York', region: 'US-East' },
  3142: { name: 'Pennsylvania', region: 'US-East' },
  3148: { name: 'Texas', region: 'US-South' },
  3153: { name: 'Washington', region: 'US-West' },
  31075: { name: 'PNW Regional', region: 'US-West' },
  31665: { name: 'Midwest Link', region: 'US-Midwest' },
  235: { name: 'United Kingdom', region: 'Europe' },
  262: { name: 'Germany', region: 'Europe' },
  302: { name: 'Canada', region: 'North America' },
  505: { name: 'Australia', region: 'Oceania' },
  9990: { name: 'Parrot Echo Test', region: 'Test' },
  4000: { name: 'Disconnect TG', region: 'Control' },
};

export const DEFAULT_TALKGROUPS: TalkgroupEntry[] = [
  { talkgroup: 3100, name: 'USA Nationwide', slot: 2, type: 'static', region: 'USA' },
  { talkgroup: 3106, name: 'California', slot: 2, type: 'static', region: 'US-West' },
  { talkgroup: 91, name: 'Worldwide', slot: 1, type: 'dynamic', region: 'Global' },
  { talkgroup: 93, name: 'North America', slot: 1, type: 'favorite', region: 'Regional' },
  { talkgroup: 3148, name: 'Texas', slot: 2, type: 'favorite', region: 'US-South' },
  { talkgroup: 9990, name: 'Parrot Echo Test', slot: 2, type: 'dynamic', region: 'Test' },
];

export const REFERENCE_TALKGROUPS: Array<{ talkgroup: number; name: string; region: string }> = [
  { talkgroup: 91, name: 'Worldwide', region: 'Global' },
  { talkgroup: 93, name: 'North America', region: 'Regional' },
  { talkgroup: 3100, name: 'USA Nationwide', region: 'USA' },
  { talkgroup: 3106, name: 'California', region: 'US-West' },
  { talkgroup: 3107, name: 'Colorado', region: 'US-West' },
  { talkgroup: 3112, name: 'Florida', region: 'US-South' },
  { talkgroup: 3136, name: 'New York', region: 'US-East' },
  { talkgroup: 3148, name: 'Texas', region: 'US-South' },
  { talkgroup: 3153, name: 'Washington', region: 'US-West' },
  { talkgroup: 302, name: 'Canada', region: 'North America' },
  { talkgroup: 235, name: 'United Kingdom', region: 'Europe' },
  { talkgroup: 262, name: 'Germany', region: 'Europe' },
  { talkgroup: 9990, name: 'Parrot Echo Test', region: 'Test' },
];

export function resolveTalkgroupName(tg: number): string {
  return TALKGROUP_NAMES[tg]?.name ?? `Talkgroup ${tg}`;
}

export function formatTarget(entry: {
  talkgroup: number;
  target?: string;
  callType?: 'group' | 'private';
}): string {
  if (entry.target && entry.target.trim()) return entry.target.trim();
  if (entry.callType === 'private' || entry.talkgroup === 9990 || entry.talkgroup === 4000) {
    return entry.talkgroup > 0 ? String(entry.talkgroup) : 'Private';
  }
  return entry.talkgroup > 0 ? `TG ${entry.talkgroup}` : '—';
}

export function formatRssi(rssi: number): string {
  if (!Number.isFinite(rssi) || rssi >= 0) return '—';
  const dbm = Math.round(rssi);
  // Standard VHF/UHF S-meter scale matching Pi-Star (S9 = -93 dBm, 6 dB per S-unit)
  if (dbm >= -93) {
    const over = dbm + 93;
    return over > 0 ? `S9+${over}dB (${dbm} dBm)` : `S9 (${dbm} dBm)`;
  }
  const s = Math.max(0, Math.min(9, Math.round((dbm + 147) / 6)));
  return `S${s} (${dbm} dBm)`;
}

export function formatTemp(tempC: number, unit: TempUnit): string {
  if (unit === 'F') {
    return `${(tempC * 9 / 5 + 32).toFixed(1)} °F`;
  }
  return `${tempC.toFixed(1)} °C`;
}

export function formatUptime(uptimeSec: number): string {
  const days = Math.floor(uptimeSec / 86400);
  const hours = Math.floor((uptimeSec % 86400) / 3600);
  const mins = Math.floor((uptimeSec % 3600) / 60);
  if (days > 0) return `${days}d ${String(hours).padStart(2, '0')}h`;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m`;
  return `${mins}m`;
}

export function formatDuration(sec: number): string {
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function formatClockTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatRelativeAge(ts: number | null, now: number): string {
  if (!ts) return 'Never';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

export function sanitizeCallsign(call: string): string {
  return call.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
}

/** Escape spreadsheet formula prefixes before writing CSV cells */
function escapeCsvCell(value: string | number): string {
  const raw = String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportCallsToCsv(calls: CallRecord[]): void {
  const header = ['Timestamp', 'Callsign', 'DMR ID', 'Name', 'Location', 'Talkgroup', 'TG Name', 'Slot', 'Source', 'Duration (s)', 'BER (%)', 'RSSI (dBm)', 'Loss (%)'];
  const rows = calls.map((c) => [
    new Date(c.timestamp).toISOString(),
    c.callsign,
    c.dmrId,
    c.name,
    c.location,
    formatTarget(c),
    c.talkgroupName,
    `TS${c.slot}`,
    c.source,
    c.durationSec.toFixed(1),
    c.ber.toFixed(2),
    c.rssi < 0 ? c.rssi.toFixed(0) : '',
    c.loss.toFixed(1),
  ].map(escapeCsvCell).join(','));

  const csv = [header.map(escapeCsvCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `hotspot-traffic-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function playAudioCue(kind: 'rx' | 'tx' | 'alert'): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    if (kind === 'tx') {
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1040, ctx.currentTime + 0.08);
    } else if (kind === 'alert') {
      osc.frequency.setValueAtTime(520, ctx.currentTime);
      osc.frequency.setValueAtTime(420, ctx.currentTime + 0.09);
    } else {
      osc.frequency.setValueAtTime(660, ctx.currentTime);
    }
    gain.gain.setValueAtTime(0.035, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch {
    // Ignore autoplay or Web Audio restrictions
  }
}

export function buildPiStarForwarderScript(ingestEndpoint: string, token: string): string {
  return `#!/usr/bin/env python3
"""
Pi-Star / WPSD Live Forwarder for Hotspot Watch (Read-Only Safe)
Reads /var/log/pi-star/MMDVM-*.log and /etc/mmdvmhost without modifying
any Pi-Star settings, services, or your read-only SD card.

Quick test (no rpi-rw needed):
  Save this file to /tmp/hotspot_forwarder.py, then run:
  export HOTSPOT_INGEST_TOKEN="${token}"
  python3 /tmp/hotspot_forwarder.py
"""
import configparser, glob, json, os, re, shutil, socket, time, urllib.request

ENDPOINT = os.environ.get("HOTSPOT_ENDPOINT", "${ingestEndpoint}")
TOKEN = os.environ.get("HOTSPOT_INGEST_TOKEN", "${token}")
LOG_GLOB = "/var/log/pi-star/MMDVM-*.log"
MMDVM_INI = "/etc/mmdvmhost"

START_RE = re.compile(
    r"DMR Slot (?P<slot>[12]), received (?P<src>RF|network) (?:voice header|late entry) from (?P<call>[A-Z0-9]+) to (?P<tg_prefix>TG )?(?P<dest>[A-Z0-9]+)"
)
END_RE = re.compile(
    r"DMR Slot (?P<slot>[12]), received (?P<src>RF|network) (?:end of voice transmission|transmission lost)"
    r"(?: from (?P<call>[A-Z0-9]+) to (?P<tg_prefix>TG )?(?P<dest>[A-Z0-9]+))?"
    r",?\\s*(?P<dur>[\\d.]+) seconds"
    r"(?:,\\s*(?P<loss>[\\d.]+)% packet loss)?"
    r"(?:,\\s*BER:\\s*(?P<ber>[\\d.]+)%?)?"
    r"(?:,\\s*RSSI:\\s*(?P<rmin>-?\\d+)/(?P<rmax>-?\\d+)/(?P<ravg>-?\\d+)\\s*dBm)?"
)
WATCHDOG_RE = re.compile(
    r"DMR Slot (?P<slot>[12]), (?P<src>RF|network) watchdog has expired,\\s*(?P<dur>[\\d.]+) seconds"
    r"(?:,\\s*(?P<loss>[\\d.]+)% packet loss)?"
    r"(?:,\\s*BER:\\s*(?P<ber>[\\d.]+)%?)?"
)

def parse_dest(tg_prefix, dest_raw):
    dest = (dest_raw or "").strip().upper()
    if tg_prefix and dest.isdigit():
        num = int(dest)
        return {"talkgroup": num, "target": f"TG {num}", "callType": "group"}
    if dest.isdigit():
        return {"talkgroup": int(dest), "target": dest, "callType": "private"}
    if dest:
        return {"talkgroup": 0, "target": dest, "callType": "private"}
    return {"talkgroup": 0, "target": "", "callType": "group"}

def post_event(payload):
    try:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            ENDPOINT,
            data=data,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {TOKEN}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            resp.read()
    except Exception as err:
        print("Forwarder push failed:", err, flush=True)

def read_mmdvm_meta():
    meta = {}
    if not os.path.exists(MMDVM_INI):
        return meta
    try:
        cfg = configparser.ConfigParser(interpolation=None)
        cfg.read(MMDVM_INI)
        if cfg.has_section("General"):
            call = cfg.get("General", "Callsign", fallback="").strip()
            dmr_id = cfg.get("General", "Id", fallback="").strip()
            if call:
                meta["callsign"] = call
            if dmr_id.isdigit():
                meta["dmrId"] = int(dmr_id)
        if cfg.has_section("Info"):
            rx = cfg.get("Info", "RXFrequency", fallback="").strip()
            tx = cfg.get("Info", "TXFrequency", fallback="").strip()
            if rx.isdigit():
                meta["rxFreqMhz"] = round(int(rx) / 1_000_000.0, 4)
            if tx.isdigit():
                meta["txFreqMhz"] = round(int(tx) / 1_000_000.0, 4)
            if rx.isdigit() and tx.isdigit():
                meta["duplexMode"] = "Simplex" if rx == tx else "Duplex"
        if cfg.has_section("DMR"):
            cc = cfg.get("DMR", "ColorCode", fallback="").strip()
            if cc.isdigit():
                meta["colorCode"] = int(cc)
    except Exception:
        pass
    return meta

def read_memory_pct():
    try:
        info = {}
        with open("/proc/meminfo") as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 2:
                    info[parts[0].rstrip(":")] = int(parts[1])
        total = info.get("MemTotal", 0)
        avail = info.get("MemAvailable", info.get("MemFree", 0))
        if total > 0:
            return round(((total - avail) / total) * 100)
    except OSError:
        pass
    return 0

def read_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return ""

def read_pi_health(meta):
    temp_c = 0.0
    try:
        with open("/sys/class/thermal/thermal_zone0/temp") as f:
            temp_c = int(f.read().strip()) / 1000.0
    except OSError:
        pass
    load_1m = os.getloadavg()[0] if hasattr(os, "getloadavg") else 0.0
    uptime_s = 0
    try:
        with open("/proc/uptime") as f:
            uptime_s = int(float(f.read().split()[0]))
    except OSError:
        pass
    disk_pct = 0
    try:
        usage = shutil.disk_usage("/")
        disk_pct = round((usage.used / usage.total) * 100)
    except OSError:
        pass
    health = {
        "hostname": socket.gethostname(),
        "cpuTempC": round(temp_c, 1),
        "cpuLoad": round(load_1m, 2),
        "memoryPct": read_memory_pct(),
        "diskPct": disk_pct,
        "uptimeSec": uptime_s,
        "networkConnected": True,
    }
    ip = read_local_ip()
    if ip:
        health["localIp"] = ip
    health.update(meta)
    return health

def latest_log():
    files = sorted(glob.glob(LOG_GLOB))
    return files[-1] if files else None

def main():
    meta = read_mmdvm_meta()
    log_path = latest_log()
    if not log_path:
        raise SystemExit(f"No MMDVM log found matching {LOG_GLOB}")
    print(f"Read-only tailing {log_path} -> {ENDPOINT}", flush=True)
    active_by_slot = {}
    last_health = 0.0
    last_rotate_check = time.time()
    f = open(log_path, "r", errors="ignore")
    f.seek(0, os.SEEK_END)
    try:
        while True:
            line = f.readline()
            now = time.time()
            if not line:
                if now - last_health >= 10:
                    post_event({"type": "health", "health": read_pi_health(meta)})
                    last_health = now
                if now - last_rotate_check >= 15:
                    newest = latest_log()
                    if newest and newest != log_path:
                        f.close()
                        log_path = newest
                        print(f"Rotated to {log_path}", flush=True)
                        f = open(log_path, "r", errors="ignore")
                    last_rotate_check = now
                time.sleep(0.25)
                continue

            m = START_RE.search(line)
            if m:
                slot = int(m.group("slot"))
                src = "RF" if m.group("src") == "RF" else "Net"
                dest = parse_dest(m.group("tg_prefix"), m.group("dest"))
                info = {
                    "callsign": m.group("call"),
                    "slot": slot,
                    "source": src,
                    **dest,
                }
                active_by_slot[slot] = info
                post_event({"type": "call:start", **info})
                continue

            m = END_RE.search(line) or WATCHDOG_RE.search(line)
            if m:
                slot = int(m.group("slot"))
                prev = active_by_slot.pop(slot, None) or {}
                groups = m.groupdict()
                call = groups.get("call") or prev.get("callsign")
                if not call:
                    continue
                src = "RF" if m.group("src") == "RF" else "Net"
                if groups.get("dest"):
                    dest = parse_dest(groups.get("tg_prefix"), groups.get("dest"))
                else:
                    dest = {
                        "talkgroup": int(prev.get("talkgroup", 0)),
                        "target": prev.get("target", ""),
                        "callType": prev.get("callType", "group"),
                    }
                payload = {
                    "type": "call:end",
                    "callsign": call,
                    "slot": slot,
                    "source": src,
                    **dest,
                    "durationSec": float(groups.get("dur") or 0.5),
                    "loss": float(groups.get("loss") or 0.0),
                    "ber": float(groups.get("ber") or 0.0),
                }
                if groups.get("ravg") is not None:
                    payload["rssi"] = float(groups["ravg"])
                post_event(payload)
    finally:
        f.close()

if __name__ == "__main__":
    main()
`;
}
