#!/usr/bin/env python3
"""
Pi-Star / WPSD Live Forwarder for Hotspot Watch (Read-Only Safe)

Reads /var/log/pi-star/MMDVM-*.log and /etc/mmdvmhost in read-only mode
without changing any Pi-Star settings, services, or your (ro) SD card.

Quick test (no rpi-rw needed):
  1. Edit the two lines under USER SETTINGS below.
  2. Copy ONLY this one file to your Pi-Star:
       scp scripts/hotspot_forwarder.py pi-star@<pi-star-ip>:/tmp/
  3. Run it on your Pi-Star:
       python3 /tmp/hotspot_forwarder.py

Tip for permanent install: store at /home/pi-star/hotspot_forwarder.py
and run `chmod 700 /home/pi-star/hotspot_forwarder.py` so only pi-star
can read your token.
"""
import configparser
import glob
import json
import os
import re
import shutil
import socket
import sys
import time
import urllib.request

# =====================================================================
# USER SETTINGS — EDIT THESE TWO LINES BEFORE COPYING TO YOUR PI-STAR
# =====================================================================

# 1. URL of your Hotspot Watch server on your home LAN.
#    Replace <app-server-ip> with the numeric IP shown under
#    "Home LAN URLs" in the Setup tab (do NOT use "localhost").
#    Example: "http://10.0.0.229:3000/api/hotspot/ingest"

HOTSPOT_ENDPOINT = ""

# 2. Must match HOTSPOT_INGEST_TOKEN in your Hotspot Watch server's .env.
#    (If you leave the server's .env blank, the Setup tab shows a fresh
#    generated token on startup — copy it into both places so restarts
#    don't break the connection.)

HOTSPOT_INGEST_TOKEN = ""

# =====================================================================
# OPTIONAL PATH OVERRIDES (Defaults work for standard Pi-Star / WPSD)
# =====================================================================

LOG_GLOB = "/var/log/pi-star/MMDVM-*.log"
MMDVM_INI = "/etc/mmdvmhost"

# Environment variables (if set) override the values above.
ENDPOINT = (os.environ.get("HOTSPOT_ENDPOINT") or HOTSPOT_ENDPOINT).strip()
TOKEN = (os.environ.get("HOTSPOT_INGEST_TOKEN") or HOTSPOT_INGEST_TOKEN).strip()
LOG_GLOB = os.environ.get("MMDVM_LOG_GLOB", LOG_GLOB).strip()
MMDVM_INI = os.environ.get("MMDVM_INI_PATH", MMDVM_INI).strip()

START_RE = re.compile(
    r"DMR Slot (?P<slot>[12]), received (?P<src>RF|network) (?:voice header|late entry) from (?P<call>[A-Z0-9]+) to (?P<tg_prefix>TG )?(?P<dest>[A-Z0-9]+)"
)
END_RE = re.compile(
    r"DMR Slot (?P<slot>[12]), received (?P<src>RF|network) (?:end of voice transmission|transmission lost)"
    r"(?: from (?P<call>[A-Z0-9]+) to (?P<tg_prefix>TG )?(?P<dest>[A-Z0-9]+))?"
    r",?\s*(?P<dur>[\d.]+) seconds"
    r"(?:,\s*(?P<loss>[\d.]+)% packet loss)?"
    r"(?:,\s*BER:\s*(?P<ber>[\d.]+)%?)?"
    r"(?:,\s*RSSI:\s*(?P<rmin>-?\d+)/(?P<rmax>-?\d+)/(?P<ravg>-?\d+)\s*dBm)?"
)
WATCHDOG_RE = re.compile(
    r"DMR Slot (?P<slot>[12]), (?P<src>RF|network) watchdog has expired,\s*(?P<dur>[\d.]+) seconds"
    r"(?:,\s*(?P<loss>[\d.]+)% packet loss)?"
    r"(?:,\s*BER:\s*(?P<ber>[\d.]+)%?)?"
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
    if not ENDPOINT or not TOKEN:
        raise SystemExit(
            "Open hotspot_forwarder.py and fill in HOTSPOT_ENDPOINT and\n"
            "HOTSPOT_INGEST_TOKEN under USER SETTINGS at the top of the file."
        )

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
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
