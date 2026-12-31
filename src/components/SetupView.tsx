import { useEffect, useState } from 'react';
import { Check, Copy, Radio, RefreshCw, Send } from 'lucide-react';
import type {
  BrandMeisterDevice,
  FeedMode,
  HotspotState,
  SetupInfo,
  TalkgroupEntry,
  UserPreferences,
} from '../types/dmr.ts';
import { buildPiStarForwarderScript, formatRelativeAge, resolveTalkgroupName } from '../lib/dmrData.ts';

interface SetupViewProps {
  hotspot: HotspotState;
  setupInfo: SetupInfo | null;
  onRefreshSetup: () => void;
  onSwitchMode: (mode: FeedMode) => Promise<void>;
  prefs: UserPreferences;
  onUpdatePrefs: (patch: Partial<UserPreferences>) => void;
  onImportTalkgroups: (entries: TalkgroupEntry[], bmDeviceId: string) => void;
  bmDeviceId: string;
  bmDevice: BrandMeisterDevice | null;
  onSetBmDevice: (device: BrandMeisterDevice | null) => void;
  bmQuery: string;
  onSetBmQuery: (q: string) => void;
}

export function SetupView({
  hotspot,
  setupInfo,
  onRefreshSetup,
  onSwitchMode,
  prefs,
  onUpdatePrefs,
  onImportTalkgroups,
  bmDeviceId,
  bmDevice,
  onSetBmDevice,
  bmQuery,
  onSetBmQuery,
}: SetupViewProps) {
  const [bmLoading, setBmLoading] = useState(false);
  const [bmError, setBmError] = useState<string | null>(null);
  const [bmNotice, setBmNotice] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [copiedId, setCopiedId] = useState<'script' | 'curl' | 'token' | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [modeBusy, setModeBusy] = useState(false);

  useEffect(() => {
    onRefreshSetup();
  }, [onRefreshSetup]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  const copyText = async (text: string, id: 'script' | 'curl' | 'token') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard blocked in restricted iframe
    }
  };

  const handleBmLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = bmQuery.trim().toUpperCase();
    if (!q) return;
    setBmLoading(true);
    setBmError(null);
    setBmNotice(null);
    onSetBmDevice(null);
    try {
      const resp = await fetch(`/api/brandmeister/device?q=${encodeURIComponent(q)}`);
      const data = await resp.json();
      if (!resp.ok) {
        setBmError(data.error || 'BrandMeister lookup failed.');
        return;
      }
      onSetBmDevice(data.device as BrandMeisterDevice);
    } catch {
      setBmError('Network error while contacting BrandMeister API v2.');
    } finally {
      setBmLoading(false);
    }
  };

  const handleImportDevice = () => {
    if (!bmDevice) return;
    const entries: TalkgroupEntry[] = bmDevice.talkgroups.map((t) => ({
      talkgroup: t.talkgroup,
      name: resolveTalkgroupName(t.talkgroup),
      slot: t.slot,
      type: t.type,
      region: 'BrandMeister',
    }));
    onImportTalkgroups(entries, String(bmDevice.id));
    setBmNotice(
      entries.length > 0
        ? `Linked device ${bmDevice.id} and imported ${entries.length} talkgroups.`
        : `Linked device ${bmDevice.id} for BrandMeister talkgroup sync.`,
    );
  };

  const handleModeChange = async (mode: FeedMode) => {
    if (mode === hotspot.mode || modeBusy) return;
    setModeBusy(true);
    try {
      await onSwitchMode(mode);
    } finally {
      setModeBusy(false);
    }
  };

  const handleSendTest = async () => {
    setTestNotice(null);
    try {
      const resp = await fetch('/api/hotspot/test-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callsign: prefs.myCallsign || 'W1TEST' }),
      });
      if (resp.ok) {
        setTestNotice('Sent loopback test call over WebSocket. Check Overview or Traffic log.');
      } else {
        const data = await resp.json();
        setTestNotice(data.error || 'Test event rejected.');
      }
    } catch {
      setTestNotice('Could not send test packet.');
    }
  };

  const endpoint = setupInfo?.ingestEndpoint || `${window.location.origin}/api/hotspot/ingest`;
  const token = setupInfo?.ingestToken || '';
  const forwarderScript = buildPiStarForwarderScript(endpoint, token);
  const curlCmd = `curl -X POST "${endpoint}" \\
  -H "Authorization: Bearer ${token}" \\
  -H "Content-Type: application/json" \\
  -d '{"type":"call:end","callsign":"${prefs.myCallsign || 'W1TEST'}","slot":2,"source":"RF","talkgroup":9990,"durationSec":4.2,"ber":0.45,"rssi":-76}'`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          Setup &amp; connection
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Connect your home Pi-Star or WPSD hotspot for real-time monitoring, pull metadata from BrandMeister, or adjust display preferences.
        </p>
      </div>

      {/* Feed Mode Selector */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Active data source</h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {hotspot.mode === 'sample'
                ? 'Showing sample radio traffic so you can preview the dashboard before linking your hotspot.'
                : hotspot.mode === 'local'
                  ? setupInfo?.localLog.available
                    ? `Reading ${setupInfo.localLog.activeLogFile} directly in read-only mode.`
                    : setupInfo?.localLog.error || 'Local MMDVM log directory not found on this host.'
                  : !hotspot.lastIngestAt
                    ? 'No feed detected from hotspot_forwarder.py yet. Start the script on your Pi-Star to stream live data.'
                    : hotspot.active || now - hotspot.lastIngestAt <= 35_000
                      ? `Forwarder live · Receiving packets at POST /api/hotspot/ingest · Last packet ${formatRelativeAge(hotspot.lastIngestAt, now)}.`
                      : `Forwarder offline · No heartbeat for ${formatRelativeAge(hotspot.lastIngestAt, now)}. Check that hotspot_forwarder.py is running on your Pi-Star.`}
            </p>
          </div>

          <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F16] border border-slate-200 dark:border-slate-800 shrink-0 self-start">
            <button
              type="button"
              disabled={modeBusy}
              onClick={() => void handleModeChange('sample')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                hotspot.mode === 'sample'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Sample feed
            </button>
            <button
              type="button"
              disabled={modeBusy}
              onClick={() => void handleModeChange('local')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                hotspot.mode === 'local'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Local log
            </button>
            <button
              type="button"
              disabled={modeBusy}
              onClick={() => void handleModeChange('bridge')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                hotspot.mode === 'bridge'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              LAN bridge
            </button>
          </div>
        </div>

        {(setupInfo?.localLog || (setupInfo?.lanUrls && setupInfo.lanUrls.length > 0)) && (
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Local log path (read-only)</div>
              <div className="mt-1 font-mono text-[11px] text-slate-900 dark:text-slate-100 break-all">
                {setupInfo?.localLog.activeLogFile || setupInfo?.localLog.logDir || '/var/log/pi-star'}
              </div>
              <div className={`mt-0.5 text-[11px] ${setupInfo?.localLog.available ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}`}>
                {setupInfo?.localLog.available
                  ? 'Detected — no forwarder script needed on this host.'
                  : 'Mount /var/log/pi-star or use LAN bridge if running on another device.'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Offline DMR directory (user.csv)</div>
              <div className="mt-1 font-mono text-[11px] text-slate-900 dark:text-slate-100 break-all">
                {setupInfo?.localDirectory?.path || 'data/user.csv'}
              </div>
              <div className={`mt-0.5 text-[11px] ${setupInfo?.localDirectory?.available ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}`}>
                {setupInfo?.localDirectory?.available
                  ? `Loaded · ${setupInfo.localDirectory.count.toLocaleString()} records (instant hero lookup).`
                  : 'Place RadioID user.csv here for free offline operator names.'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Home LAN URLs (open on phone/tablet)</div>
              <div className="mt-1 font-mono text-[11px] text-slate-900 dark:text-slate-100 break-all">
                {setupInfo?.lanUrls && setupInfo.lanUrls.length > 0
                  ? setupInfo.lanUrls.join(' · ')
                  : 'Available when self-hosted on your local network'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Use http:// and the numeric IP on mobile browsers to skip .local mDNS issues.
              </div>
            </div>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Pi-Star / WPSD Forwarder & Test */}
        <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-6 space-y-5">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Pi-Star / WPSD live forwarder
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Run this Python 3 script on your hotspot Raspberry Pi to stream real MMDVMHost RF &amp; Net traffic plus CPU temperature to this dashboard.
              </p>
            </div>
            <button
              type="button"
              onClick={onRefreshSetup}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 transition-colors shrink-0"
              aria-label="Refresh connection info"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Ingest endpoint</div>
              <div className="mt-1 font-mono text-[11px] text-slate-900 dark:text-slate-100 break-all">
                {endpoint}
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">
                  Bearer token ({setupInfo?.ingestTokenFromEnv ? 'env secret' : 'session'})
                </span>
                <button
                  type="button"
                  onClick={() => void copyText(token, 'token')}
                  className="inline-flex items-center gap-1 text-[11px] text-sky-600 dark:text-sky-400 hover:underline"
                >
                  {copiedId === 'token' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedId === 'token' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-900 dark:text-slate-100 truncate">
                {token || 'Loading…'}
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">hotspot_forwarder.py</span>
              <button
                type="button"
                onClick={() => void copyText(forwarderScript, 'script')}
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {copiedId === 'script' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === 'script' ? 'Copied script' : 'Copy script'}
              </button>
            </div>
            <pre className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090C11] text-[11px] font-mono text-slate-800 dark:text-slate-300 overflow-x-auto max-h-64 leading-relaxed">
              {forwarderScript}
            </pre>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Quick curl test</span>
              <button
                type="button"
                onClick={() => void copyText(curlCmd, 'curl')}
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {copiedId === 'curl' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === 'curl' ? 'Copied' : 'Copy curl'}
              </button>
            </div>
            <pre className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090C11] text-[11px] font-mono text-slate-800 dark:text-slate-300 overflow-x-auto leading-relaxed">
              {curlCmd}
            </pre>
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {setupInfo?.ingestTokenFromEnv
                ? 'Using persistent HOTSPOT_INGEST_TOKEN from environment.'
                : 'Tip: Set HOTSPOT_INGEST_TOKEN in Secrets for a permanent token across restarts.'}
            </span>
            <button
              type="button"
              onClick={() => void handleSendTest()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              Send test packet
            </button>
          </div>

          {testNotice && (
            <div className="text-xs text-emerald-600 dark:text-emerald-400">
              {testNotice}
            </div>
          )}
        </section>

        {/* Right: BrandMeister Device Lookup + Preferences */}
        <div className="lg:col-span-5 space-y-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-6 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                BrandMeister device lookup
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Pull real hotspot registration metadata and static talkgroups from api.brandmeister.network.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                <span className={setupInfo?.hasBrandMeisterKey ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-500 dark:text-slate-400'}>
                  {setupInfo?.hasBrandMeisterKey
                    ? 'Server API key detected'
                    : 'Server API key not set in .env'}
                </span>
                {bmDeviceId && (
                  <>
                    <span className="text-slate-400 dark:text-slate-600" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      Synced device {bmDeviceId}
                    </span>
                  </>
                )}
              </div>
            </div>

            <form onSubmit={handleBmLookup} className="flex items-center gap-2">
              <input
                type="text"
                value={bmQuery}
                onChange={(e) => onSetBmQuery(e.target.value.toUpperCase())}
                placeholder="Callsign or DMR Device ID"
                className="flex-1 min-w-0 px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                type="submit"
                disabled={bmLoading || !bmQuery.trim()}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {bmLoading ? 'Checking…' : 'Fetch'}
              </button>
            </form>

            {bmError && (
              <div className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/5 text-xs text-rose-600 dark:text-rose-400">
                {bmError}
              </div>
            )}

            {bmDevice && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-base font-semibold text-slate-900 dark:text-slate-100">
                    {bmDevice.callsign}
                  </span>
                  <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    ID {bmDevice.id}
                  </span>
                </div>
                <dl className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {bmDevice.hardware && (
                    <div className="py-1.5 flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Hardware</dt>
                      <dd className="font-mono text-slate-900 dark:text-slate-100 truncate">{bmDevice.hardware}</dd>
                    </div>
                  )}
                  {(bmDevice.tx || bmDevice.rx) && (
                    <div className="py-1.5 flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">TX / RX</dt>
                      <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {bmDevice.tx || '—'} / {bmDevice.rx || '—'} MHz
                      </dd>
                    </div>
                  )}
                  {bmDevice.last_seen && (
                    <div className="py-1.5 flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Last seen</dt>
                      <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{bmDevice.last_seen}</dd>
                    </div>
                  )}
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">Talkgroups</dt>
                    <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {bmDevice.talkgroups.length} linked
                    </dd>
                  </div>
                </dl>
                <button
                  type="button"
                  onClick={handleImportDevice}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <Radio className="w-3.5 h-3.5" />
                  Sync Talkgroups with BrandMeister
                </button>
                {bmNotice && (
                  <div className="text-xs text-emerald-600 dark:text-emerald-400">
                    {bmNotice}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Operator Preferences */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pb-3 border-b border-slate-200 dark:border-slate-800">
              Preferences
            </h2>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  My callsign
                </label>
                <input
                  type="text"
                  value={prefs.myCallsign}
                  onChange={(e) => onUpdatePrefs({ myCallsign: e.target.value.toUpperCase() })}
                  placeholder="e.g. W1AW"
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  My DMR ID
                </label>
                <input
                  type="text"
                  value={prefs.myDmrId}
                  onChange={(e) => onUpdatePrefs({ myDmrId: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                  placeholder="3100001"
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 pt-1">
              <span className="text-xs text-slate-600 dark:text-slate-400">Temperature units</span>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0F16] border border-slate-200 dark:border-slate-800">
                {(['C', 'F'] as const).map((unit) => (
                  <button
                    key={unit}
                    type="button"
                    onClick={() => onUpdatePrefs({ tempUnit: unit })}
                    className={`px-3 py-1 text-xs font-mono font-medium rounded-md transition-colors ${
                      prefs.tempUnit === unit
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    °{unit}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-600 dark:text-slate-400">BER alert threshold</span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {prefs.berAlertThreshold.toFixed(1)}%
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={6.0}
                step={0.1}
                value={prefs.berAlertThreshold}
                onChange={(e) => onUpdatePrefs({ berAlertThreshold: Number(e.target.value) })}
                className="w-full accent-sky-600"
              />
            </div>

            <div className="flex items-center justify-between gap-4 pt-1">
              <div>
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">Audio alert cue</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Subtle tone on RF activity or high BER
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.audioCueEnabled}
                onClick={() => onUpdatePrefs({ audioCueEnabled: !prefs.audioCueEnabled })}
                className={`px-3 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                  prefs.audioCueEnabled
                    ? 'bg-sky-600 border-sky-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {prefs.audioCueEnabled ? 'On' : 'Off'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-4 pt-1">
              <span className="text-xs text-slate-600 dark:text-slate-400">Appearance</span>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0F16] border border-slate-200 dark:border-slate-800">
                {(['dark', 'light'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => onUpdatePrefs({ theme: t })}
                    className={`px-3 py-1 text-xs capitalize font-medium rounded-md transition-colors ${
                      prefs.theme === t
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
