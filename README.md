# Hotspot Watch

A clean, real-time web monitor for personal **Pi-Star / WPSD DMR hotspots**, built to run right on your home LAN.

No BrandMeister API key is required to monitor your local traffic — everything comes straight from your hotspot's MMDVM logs in **read-only mode** with no router port-forwarding and no changes to Pi-Star's `(ro)` SD card.

![Hotspot Watch dashboard on a desktop browser, showing live MMDVM radio activity, operator and talkgroup details, a signal trace, and recent traffic in a dark, information-rich monitoring interface](images/hotspot-watch-screenshot.png)

## Features

- **Live RF Stage & Dual-Trace Signal Scope:** Active callsign, talkgroup, timeslot, RF vs. Net indicator, live call duration, and real-time BER (%), Packet Loss % canvas trace with hover crosshair.
- **Traffic Log & Export:** Searchable, filterable Last Heard log (`RF`/`Net`, `TS1`/`TS2`) with formula-safe CSV export.
- **RadioID Lookup:** Instant offline operator names, locations, and DMR IDs using RadioID's free `data/user.csv` file, plus click-to-lookup via `radioid.net`.
- **Talkgroups:** Save favorites, static, and dynamic talkgroups locally, with optional BrandMeister API v2 static talkgroup sync.
- **Three Implementation Options:**
  - `LAN bridge` — Receives live HTTP packets from the single-file `scripts/hotspot_forwarder.py` running on your Pi-Star (ideal for **Pi Zero W / `armv6l`** hotspots while Hotspot Watch runs on another LAN computer).
  - `Local log` — Reads `/var/log/pi-star/MMDVM-*.log` and `/etc/mmdvmhost` directly in read-only mode (ideal when running on a Pi 3/4/5 with 1 GB+ RAM, or with read-only Docker volume mounts).
  - `Sample feed` — Generates preview traffic before a hotspot is connected.

---

## Step 1: Launch Hotspot Watch on Your LAN Computer

Choose **Docker Compose** or **Node.js (Node 20+)** on any Linux, macOS, or Windows machine on the same home network as your Pi-Star.

First, create a minimal `.env` file in the project root with a fixed token so restarts never change it:

```env
HOTSPOT_MODE="bridge"
HOTSPOT_INGEST_TOKEN="pick-any-long-random-string"
```

*(Leave `HOST_BIND="0.0.0.0"` or omit it so it defaults to `0.0.0.0`. Do **not** put your Pi-Star's IP address in `.env` — Hotspot Watch never needs it.)*

### Option A: Docker Compose (Recommended)

```bash
docker compose up -d --build
```

*(If running Docker directly on a Pi-Star 3/4/5 host, uncomment the read-only `volumes:` lines in `docker-compose.yml` to use **Local log** mode and skip the Python forwarder completely.)*

### Option B: Directly with Node.js (Node 20+)

```bash
npm ci
npm run build
npm run start:lan
```

*(If `/var/log/pi-star/MMDVM-YYYY-MM-DD.log` exists on the machine, Hotspot Watch automatically starts in **Local log** mode unless `HOTSPOT_MODE` overrides it.)*

Open the dashboard using your LAN computer's numeric IP:

```text
http://<app-server-ip>:3000
```

Check the **Setup** tab under **Home LAN URLs** to confirm the numeric IP (do **not** use `localhost` when configuring Pi-Star), and confirm **LAN bridge** is selected if streaming from a separate Pi-Star.

---

## Step 2: Check Your Pi-Star Hardware & Python 3

SSH into your Pi-Star:

```bash
ssh pi-star@<pi-star-ip>
free -h && uname -m && python3 --version
```

- If you see `armv6l` and ~`477Mi` RAM with `0B` swap, that's a **Raspberry Pi Zero W** — use the lightweight single-file Python forwarder below and keep Hotspot Watch on your LAN computer.
- Notice your prompt stays `pi-star@pi-star(ro):~$` — you do **not** need `rpi-rw` to test this.

---

## Step 3: Edit the 2 Settings in `scripts/hotspot_forwarder.py`

On your computer, open `scripts/hotspot_forwarder.py` and fill in the two lines under **`USER SETTINGS`** near the top of the file:

```python
HOTSPOT_ENDPOINT = "http://<app-server-ip>:3000/api/hotspot/ingest"
HOTSPOT_INGEST_TOKEN = "<same-token-as-your-server-.env>"
```

That is the **only** file you need to edit or copy to Pi-Star — no separate `.env` file on the hotspot.

---

## Step 4: Copy & Run on Pi-Star (Quick Test, Read-Only)

From your **computer's terminal** (inside the Hotspot Watch folder), copy that single file to `/tmp/` on your Pi-Star:

```bash
scp scripts/hotspot_forwarder.py pi-star@<pi-star-ip>:/tmp/
```

Back in your **Pi-Star SSH session**, confirm it arrived and start it:

```bash
ls -lh /tmp/hotspot_forwarder.py
python3 /tmp/hotspot_forwarder.py
```

Healthy startup prints:

```text
Read-only tailing /var/log/pi-star/MMDVM-YYYY-MM-DD.log -> http://<app-server-ip>:3000/api/hotspot/ingest
```

---

## Step 5: Confirm Live Data on the Dashboard

1. Open `http://<app-server-ip>:3000` (refresh once if needed).
2. Within ~10 seconds on **Overview**, verify:
   - Status line updates to **`LAN bridge feed · pi-star · Last packet Just now`**.
   - Real Pi-Star telemetry appears (CPU temp, load, memory, disk, uptime, local IP, frequency, color code, callsign).
3. **Key up your radio** (for example, a quick test on TG `9990` Parrot or an active talkgroup). Because the forwarder starts at the end of today's log, new calls appear live right away.
4. Press `Ctrl+C` in the Pi-Star SSH window anytime to stop the forwarder cleanly.

---

## Step 6 (Optional): Auto-Start on Boot with `systemd`

`/tmp/` clears on every reboot. Once your quick test works, save `hotspot_forwarder.py` permanently on your Pi-Star and create a `systemd` service (no extra file to copy):

In your **Pi-Star SSH session**:

```bash
rpi-rw
mv /tmp/hotspot_forwarder.py /home/pi-star/hotspot_forwarder.py
chmod 700 /home/pi-star/hotspot_forwarder.py
sudo tee /etc/systemd/system/hotspot-forwarder.service > /dev/null <<'EOF'
[Unit]
Description=Hotspot Watch Read-Only Pi-Star Log Forwarder
After=network-online.target mmdvmhost.service
Wants=network-online.target

[Service]
Type=simple
User=pi-star
ExecStart=/usr/bin/python3 /home/pi-star/hotspot_forwarder.py
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now hotspot-forwarder
sudo systemctl status hotspot-forwarder --no-pager
rpi-ro
```

- **Check live logs anytime:** `journalctl -u hotspot-forwarder -f`
- **Stop and disable later:** `rpi-rw && sudo systemctl disable --now hotspot-forwarder && rpi-ro`
- **Reserve static DHCP IPs** on your router for both `<app-server-ip>` and `<pi-star-ip>` so a router reboot never changes either address.
- **Auto-start Hotspot Watch on your LAN computer:** `docker-compose.yml` already sets `restart: unless-stopped`.

---

## Optional: Offline Operator Names (`data/user.csv`)

MMDVMHost logs only contain the station's **callsign** — not the operator's name, city/state, or DMR ID. To show those details instantly in the hero section with **zero per-call API traffic** and **no paid subscription**:

1. Download **`user.csv`** from **[https://radioid.net/database/dumps](https://radioid.net/database/dumps)** (a free RadioID account/download key may be required).
2. Create a `data/` folder inside your Hotspot Watch project folder **on your LAN computer** (not on your Pi-Star) and save the file as:

   ```text
   data/user.csv
   ```

3. **No restart needed:** Hotspot Watch loads `data/user.csv` automatically at startup and checks for a newer file every 60 seconds. Check **Setup → Offline DMR directory (user.csv)** to confirm the loaded record count.
4. **If using Docker:** uncomment the `./data:/app/data:ro` line under `volumes:` in `docker-compose.yml` and run `docker compose up -d`.
5. **Custom location:** set `RADIOID_CSV_PATH` in `.env` if you keep `user.csv` somewhere else.

*(Note: `data/*.csv` is already listed in `.gitignore` and `.dockerignore`, so the database stays local. Leave `RADIOID_API_TOKEN` blank if you only have a free RadioID download key — putting a download-only key in `RADIOID_API_TOKEN` causes RadioID's lookup API to return `403 access_not_permitted`.)*

---

## Troubleshooting Connection Errors

Check the exact message printed by `hotspot_forwarder.py`:

### `[Errno 111] Connection refused`
Your Pi-Star **reached** `<app-server-ip>` (the firewall is open), but nothing is accepting connections on port `3000`. On **`<app-server-ip>`**:
1. Make sure Hotspot Watch is running (check your terminal or `docker ps`).
2. Confirm it is listening on **`0.0.0.0:3000`** (not `127.0.0.1:3000`):
   - **Linux:** `ss -tlnp | grep 3000`
   - **macOS:** `lsof -iTCP:3000 -sTCP:LISTEN`
   - **Docker:** `docker ps | grep 3000` (should show `0.0.0.0:3000->3000/tcp`)
3. If it's listening only on `127.0.0.1`, confirm `HOST_BIND="0.0.0.0"` in `.env` and restart Hotspot Watch.

### `<urlopen error timed out>`
Run these two checks in your **Pi-Star SSH session**:

```bash
ping -c 3 <app-server-ip>
curl -v --max-time 4 http://<app-server-ip>:3000/api/health
```

- **If `ping` succeeds (`0% packet loss`, e.g. `ttl=64`) and `curl` times out:** the **firewall on your LAN computer** is dropping inbound TCP port `3000`:
  - **Linux (`ufw` — Ubuntu / Debian / Mint / Pop!_OS):**
    ```bash
    sudo ufw allow from 10.0.0.0/24 to any port 3000 proto tcp
    ```
    *(Swap `10.0.0.0/24` for your home subnet if different, e.g. `192.168.1.0/24`.)*
  - **Linux (`firewalld` — Fedora / RHEL):**
    ```bash
    sudo firewall-cmd --permanent --add-port=3000/tcp && sudo firewall-cmd --reload
    ```
  - **macOS:** **System Settings → Network → Firewall → Options** → allow incoming connections for `node` (or Terminal/Docker), and check Stealth Mode if still blocked.
  - **Docker:** verify `docker ps` shows `0.0.0.0:3000->3000/tcp`.
- **If `ping` also shows `100% packet loss`:** your Pi-Star and LAN computer are isolated (guest Wi-Fi, client/AP isolation, or different VLAN/subnet).

Re-test from Pi-Star:

```bash
curl --max-time 4 http://<app-server-ip>:3000/api/health
```

Once it responds with `{"ok":true,...}`, start `hotspot_forwarder.py` again.

### `HTTP Error 401: Unauthorized`
`HOTSPOT_INGEST_TOKEN` in `hotspot_forwarder.py` doesn't match the server's `.env` token (or the server restarted without `HOTSPOT_INGEST_TOKEN` set in `.env`, generating a new temporary token). Set the same value in both places and restart both.

---

## Opening on Your Phone (Home Wi-Fi)

If your phone can't reach `pi-star.local` or the dashboard:
- Always type **`http://`** and the **numeric IP** (e.g., `http://<app-server-ip>:3000`), not `.local` and not `https://`.
- Keep your phone on the **same main Wi-Fi** (not Guest/IoT Wi-Fi) with VPN or Private Relay paused.
- On **iPhone/iPad**, check **Settings → Apps → Safari (or Chrome) → Local Network → On**.

---

## Environment Variables (LAN Server `.env`)

All secrets stay on the server in `.env` (never exposed to the browser, and ignored by Git):

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOTSPOT_INGEST_TOKEN` | ephemeral | Secret Bearer token matching `hotspot_forwarder.py` |
| `HOTSPOT_MODE` | auto | `sample`, `local`, or `bridge` (auto-picks `local` if logs exist) |
| `PORT` | `3000` | HTTP and WebSocket port |
| `HOST_BIND` | `0.0.0.0` | Bind address on the **LAN server** (`0.0.0.0` lets phones/Pi-Star connect; never set this to your Pi-Star's IP) |
| `MMDVM_LOG_DIR` | `/var/log/pi-star` | Read-only path to `MMDVM-YYYY-MM-DD.log` files (`local` mode) |
| `MMDVM_INI_PATH` | `/etc/mmdvmhost` | Read-only path for callsign, DMR ID, freq, and color code (`local` mode) |
| `BRANDMEISTER_API_KEY` | empty | Optional: enables adding/removing/disconnecting talkgroups via BrandMeister API v2 |
| `RADIOID_CSV_PATH` | `data/user.csv` | Optional: path to offline RadioID `user.csv` for instant free operator names |
| `RADIOID_API_TOKEN` | empty | Optional: paid RadioID API subscription token for live API lookups (do not put a free download-only key here) |
