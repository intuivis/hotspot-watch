import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Moon, Pause, Play, Search, Sun } from 'lucide-react';
import type { AppView, CallRecord, HotspotState, UserPreferences } from '../types/dmr.ts';
import {
  formatClockTime,
  formatDuration,
  formatRelativeAge,
  formatRssi,
  formatTarget,
  formatTemp,
  formatUptime,
} from '../lib/dmrData.ts';
import { SignalScope } from './SignalScope.tsx';

interface OverviewViewProps {
  hotspot: HotspotState;
  wsConnected: boolean;
  paused: boolean;
  onTogglePause: () => void;
  prefs: UserPreferences;
  onToggleTheme: () => void;
  onInspectCall: (call: CallRecord) => void;
  onOpenLookup: (query?: string) => void;
  onNavigate: (view: AppView) => void;
}

export function OverviewView({
  hotspot,
  wsConnected,
  paused,
  onTogglePause,
  prefs,
  onToggleTheme,
  onInspectCall,
  onOpenLookup,
  onNavigate,
}: OverviewViewProps) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);

  const { active, radioState, health, recentCalls, telemetry, mode, lastIngestAt } = hotspot;

  const liveElapsedSec = active ? Math.max(0.1, (now - active.startedAt) / 1000) : 0;
  const isMyCall = (callsign: string) =>
    Boolean(prefs.myCallsign.trim()) && callsign.toUpperCase() === prefs.myCallsign.trim().toUpperCase();

  const stats = useMemo(() => {
    const windowCalls = recentCalls.slice(0, 20);
    const avgBer =
      windowCalls.length > 0
        ? windowCalls.reduce((sum, c) => sum + c.ber, 0) / windowCalls.length
        : 0;
    const peakBer =
      windowCalls.length > 0
        ? Math.max(...windowCalls.map((c) => c.ber))
        : 0;
    const rfCount = windowCalls.filter((c) => c.source === 'RF').length;

    const tgCounts = new Map<number, { tg: number; name: string; seconds: number; count: number }>();
    for (const c of recentCalls.slice(0, 60)) {
      if (c.talkgroup <= 0) continue;
      const prev = tgCounts.get(c.talkgroup) || {
        tg: c.talkgroup,
        name: c.talkgroupName,
        seconds: 0,
        count: 0,
      };
      prev.seconds += c.durationSec;
      prev.count += 1;
      tgCounts.set(c.talkgroup, prev);
    }
    const topTgs = Array.from(tgCounts.values())
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, 5);
    const maxTgSec = topTgs.length > 0 ? Math.max(...topTgs.map((t) => t.seconds), 1) : 1;

    return { avgBer, peakBer, rfCount, sampleCount: windowCalls.length, topTgs, maxTgSec };
  }, [recentCalls]);

  const rfCalls = useMemo(
    () =>
      recentCalls
        .filter(
          (c) =>
            c.source === 'RF' &&
            !c.id.startsWith('seed-') &&
            !c.id.startsWith('sample-') &&
            !c.id.startsWith('test-'),
        )
        .slice(0, 10),
    [recentCalls],
  );

  const activeStateLabel =
    radioState === 'tx'
      ? 'Transmitting · RF'
      : radioState === 'rx'
        ? 'Receiving · Net'
        : 'Standby · Idle';

  const activeDotColor =
    radioState === 'tx'
      ? 'bg-amber-500'
      : radioState === 'rx'
        ? 'bg-sky-500'
        : 'bg-slate-400 dark:bg-slate-600';

  const activeTextColor =
    radioState === 'tx'
      ? 'text-amber-600 dark:text-amber-400'
      : radioState === 'rx'
        ? 'text-sky-600 dark:text-sky-400'
        : 'text-slate-500 dark:text-slate-400';

  const berIsHigh = active ? active.ber > prefs.berAlertThreshold : false;

  const forwarderStatus: 'disconnected' | 'sample' | 'waiting' | 'offline' | 'live' =
    !wsConnected
      ? 'disconnected'
      : mode === 'sample'
        ? 'sample'
        : mode === 'bridge'
          ? !lastIngestAt
            ? 'waiting'
            : active || now - lastIngestAt <= 35_000
              ? 'live'
              : 'offline'
          : !lastIngestAt
            ? 'waiting'
            : 'live';

  const statusDotClass =
    forwarderStatus === 'live'
      ? 'bg-emerald-500'
      : forwarderStatus === 'waiting'
        ? 'bg-amber-500'
        : forwarderStatus === 'sample'
          ? 'bg-sky-500'
          : 'bg-rose-500';

  const statusLabel =
    forwarderStatus === 'disconnected'
      ? 'Hotspot Server Disconnected'
      : forwarderStatus === 'sample'
        ? 'Sample Feed'
        : mode === 'local'
          ? forwarderStatus === 'live'
            ? 'Local Log Active'
            : 'Local Log Waiting'
          : forwarderStatus === 'live'
            ? 'Hotspot Server Live'
            : forwarderStatus === 'waiting'
              ? 'Hotspot Server Not Detected'
              : 'Hotspot Server Offline';

  return (
    <div className="space-y-6">
      {/* Workspace Toolbar (separate from top header) */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
            <span className={`w-2 h-2 rounded-full ${statusDotClass}`} aria-hidden="true" />
            {statusLabel}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {mode === 'local'
              ? 'Local MMDVM log'
              : mode === 'bridge'
                ? 'LAN bridge feed'
                : 'Preview mode'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{health.hostname}</span>
          {(mode === 'bridge' || mode === 'local') && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">Last packet {formatRelativeAge(lastIngestAt, now)}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenLookup('')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors whitespace-nowrap shrink-0"
          >
            <Search className="w-3.5 h-3.5" />
            Lookup
          </button>
          <button
            type="button"
            onClick={onTogglePause}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors whitespace-nowrap shrink-0"
          >
            {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex items-center justify-center p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors shrink-0"
            aria-label={prefs.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={prefs.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {prefs.theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Primary Hero Stage: 2-Column Balanced Instrument Panel */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          {/* Left: Live Transceiver Readout */}
          <div className="lg:col-span-5 p-6 flex flex-col justify-between gap-6">
            <div>
              <div className="flex items-center justify-between gap-3">
                <span className={`inline-flex items-center gap-2 text-xs font-semibold ${activeTextColor}`}>
                  <span
                    className={`w-2 h-2 rounded-full ${activeDotColor} ${radioState !== 'idle' ? 'animate-pulse' : ''}`}
                    aria-hidden="true"
                  />
                  {activeStateLabel}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {active ? `TS${active.slot} · ${formatTarget(active)}` : `CC ${health.colorCode} · ${health.duplexMode}`}
                </span>
              </div>

              {active ? (
                <div className="mt-5">
                  <button
                    type="button"
                    onClick={() => onOpenLookup(active.callsign)}
                    className={`font-mono text-4xl sm:text-5xl font-semibold tracking-tight leading-none text-left hover:opacity-80 transition-opacity ${
                      isMyCall(active.callsign)
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-900 dark:text-slate-50'
                    }`}
                    title="Inspect station in RadioID directory"
                  >
                    {active.callsign}
                  </button>
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-slate-600 dark:text-slate-300">
                    {active.name && active.name.toUpperCase() !== active.callsign.toUpperCase() && (
                      <>
                        <span>{active.name}</span>
                        <span className="text-slate-400 dark:text-slate-600" aria-hidden="true">·</span>
                      </>
                    )}
                    <span>{active.location}</span>
                    {active.dmrId > 0 && (
                      <>
                        <span className="text-slate-400 dark:text-slate-600" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400">
                          {active.dmrId}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    {active.talkgroupName}
                    {berIsHigh && (
                      <span className="ml-2 font-medium text-rose-600 dark:text-rose-400">
                        · High BER alert
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-5">
                  <div className="font-mono text-4xl sm:text-5xl font-semibold tracking-tight leading-none text-slate-400 dark:text-slate-600">
                    Listening
                  </div>
                  <div className="mt-2.5 text-sm text-slate-600 dark:text-slate-400">
                    DMR Network {health.masterServer} on {health.rxFreqMhz.toFixed(4)} MHz
                  </div>
                  <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    {mode === 'bridge' && forwarderStatus === 'waiting' ? (
                      <>
                        No feed detected from hotspot_forwarder.py yet. Start the script on your Pi-Star.{' '}
                        <button
                          type="button"
                          onClick={() => onNavigate('setup')}
                          className="text-sky-600 dark:text-sky-400 hover:underline font-medium"
                        >
                          Open Setup
                        </button>
                      </>
                    ) : mode === 'bridge' && forwarderStatus === 'offline' ? (
                      <>
                        Forwarder stopped sending updates ({formatRelativeAge(lastIngestAt, now)}). Check that hotspot_forwarder.py is running.{' '}
                        <button
                          type="button"
                          onClick={() => onNavigate('setup')}
                          className="text-sky-600 dark:text-sky-400 hover:underline font-medium"
                        >
                          Open Setup
                        </button>
                      </>
                    ) : mode === 'local' && !lastIngestAt ? (
                      'Watching local MMDVM log directory. Waiting for next voice header.'
                    ) : (
                      'Channel clear. Ready for RF or network voice header.'
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Clean inline readout strip (no nested bordered boxes) */}
            <div className="grid grid-cols-3 gap-4 pt-5 border-t border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Duration</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {active ? `${liveElapsedSec.toFixed(1)}s` : '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">BER</div>
                <div
                  className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                    berIsHigh
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {active ? `${active.ber.toFixed(2)}%` : '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">RSSI</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {active && active.rssi < 0 ? `${Math.round(active.rssi)} dBm` : '—'}
                </div>
              </div>
            </div>
          </div>

          {/* Right: Dual-Trace Live Signal Oscilloscope */}
          <div className="lg:col-span-7 p-6 flex flex-col">
            <SignalScope
              points={telemetry}
              berAlertThreshold={prefs.berAlertThreshold}
              theme={prefs.theme}
            />
          </div>
        </div>

        {/* Full-Width 4-Column Key Telemetry Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0C1118]">
          <div className="px-6 py-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Frequency</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {health.rxFreqMhz.toFixed(4)}
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">MHz</span>
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              CC {health.colorCode} · {health.duplexMode}
            </div>
          </div>

          <div className="px-6 py-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Average BER</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {stats.avgBer.toFixed(2)}
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">%</span>
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              Peak {stats.peakBer.toFixed(2)}% · {stats.sampleCount} calls
            </div>
          </div>

          <div className="px-6 py-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Host CPU temp</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {formatTemp(health.cpuTempC, prefs.tempUnit)}
              </span>
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              Load {health.cpuLoad.toFixed(2)} · Mem {health.memoryPct}%
            </div>
          </div>

          <div className="px-6 py-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Network link</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100 truncate">
              {health.masterServer}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {health.networkConnected ? 'Linked' : 'Offline'} · Up {formatUptime(health.uptimeSec)}
            </div>
          </div>
        </div>
      </section>

      {/* Secondary Split: Recent Traffic + Local RF Activity / Talkgroup Breakdown & Hardware Health */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-6">
        {/* Recent Last Heard */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] overflow-hidden">
          <div className="px-6 py-4 flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Recent traffic</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Last {Math.min(10, recentCalls.length)} heard stations · Click any row for RadioID lookup
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('traffic')}
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline whitespace-nowrap shrink-0"
            >
              Full log
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pl-6 pr-3 font-medium">Time</th>
                  <th className="py-2.5 px-3 font-medium">Callsign</th>
                  <th className="py-2.5 px-3 font-medium hidden sm:table-cell">Station</th>
                  <th className="py-2.5 px-3 font-medium">Target</th>
                  <th className="py-2.5 px-3 font-medium">Slot</th>
                  <th className="py-2.5 px-3 font-medium">Src</th>
                  <th className="py-2.5 px-3 font-medium text-right">Dur</th>
                  <th className="py-2.5 px-3 font-medium text-right hidden md:table-cell">Loss</th>
                  <th className="py-2.5 pl-3 pr-6 font-medium text-right">BER</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {recentCalls.slice(0, 10).map((c) => {
                  const mine = isMyCall(c.callsign);
                  const highBer = c.ber > prefs.berAlertThreshold;
                  const stationLabel =
                    c.callsign === '9990'
                      ? 'Parrot Echo Test'
                      : c.callsign === '4000'
                        ? 'Disconnect TG'
                        : `${c.name} · ${c.location}`;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => onInspectCall(c)}
                      className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-2.5 pl-6 pr-3 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatClockTime(c.timestamp)}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono font-semibold whitespace-nowrap ${
                          mine
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {c.callsign}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 hidden sm:table-cell truncate max-w-[170px]">
                        {stationLabel}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatTarget(c)}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        TS{c.slot}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-medium whitespace-nowrap ${
                          c.source === 'RF'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-sky-600 dark:text-sky-400'
                        }`}
                      >
                        {c.source}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatDuration(c.durationSec)}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono tabular-nums text-right hidden md:table-cell whitespace-nowrap ${
                          c.loss > 0
                            ? 'text-amber-600 dark:text-amber-400 font-medium'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {c.loss.toFixed(0)}%
                      </td>
                      <td
                        className={`py-2.5 pl-3 pr-6 font-mono tabular-nums text-right whitespace-nowrap ${
                          highBer
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {c.ber.toFixed(2)}%
                      </td>
                    </tr>
                  );
                })}
                {recentCalls.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-10 px-6 text-center text-slate-500 dark:text-slate-400">
                      No calls logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Local RF Activity (direct from local radio) */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] overflow-hidden">
          <div className="px-6 py-4 flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Local RF activity</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Direct transmissions from your radio · BER &amp; RSSI when reported by modem
              </p>
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
              {rfCalls.length} recent
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pl-6 pr-3 font-medium">Time</th>
                  <th className="py-2.5 px-3 font-medium">Mode</th>
                  <th className="py-2.5 px-3 font-medium">Callsign</th>
                  <th className="py-2.5 px-3 font-medium">Target</th>
                  <th className="py-2.5 px-3 font-medium">Source</th>
                  <th className="py-2.5 px-3 font-medium text-right">Duration</th>
                  <th className="py-2.5 px-3 font-medium text-right">BER</th>
                  <th className="py-2.5 pl-3 pr-6 font-medium text-right">RSSI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {rfCalls.map((c) => {
                  const mine = isMyCall(c.callsign);
                  const highBer = c.ber > prefs.berAlertThreshold;
                  return (
                    <tr
                      key={`rf-${c.id}`}
                      onClick={() => onInspectCall(c)}
                      className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-2.5 pl-6 pr-3 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatClockTime(c.timestamp)}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        DMR TS{c.slot}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono font-semibold whitespace-nowrap ${
                          mine
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {c.callsign}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatTarget(c)}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">
                        {c.source}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatDuration(c.durationSec)}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono tabular-nums text-right whitespace-nowrap ${
                          highBer
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {c.ber.toFixed(2)}%
                      </td>
                      <td className="py-2.5 pl-3 pr-6 font-mono tabular-nums text-right text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {formatRssi(c.rssi)}
                      </td>
                    </tr>
                  );
                })}
                {rfCalls.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 px-6 text-center text-slate-500 dark:text-slate-400">
                      {mode === 'sample'
                        ? 'Preview mode — real RF transmissions from your radio appear here once connected.'
                        : 'No local RF transmissions logged yet. Key up your radio to capture duration, BER, and RSSI.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        </div>

        {/* Right Column: Talkgroup Activity & Hardware Details */}
        <aside className="lg:col-span-4 space-y-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-6">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Active talkgroups</h2>
              <button
                type="button"
                onClick={() => onNavigate('talkgroups')}
                className="text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline whitespace-nowrap"
              >
                Manage
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              {stats.topTgs.map((tg) => (
                <div key={tg.tg}>
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <div className="truncate">
                      <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                        TG {tg.tg}
                      </span>
                      <span className="ml-2 text-slate-500 dark:text-slate-400">{tg.name}</span>
                    </div>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                      {formatDuration(tg.seconds)} · {tg.count}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-sky-500"
                      style={{ width: `${Math.max(6, Math.round((tg.seconds / stats.maxTgSec) * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
              {stats.topTgs.length === 0 && (
                <div className="text-xs text-slate-500 dark:text-slate-400">No talkgroup activity yet.</div>
              )}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-6">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pb-3 border-b border-slate-200 dark:border-slate-800">
              Hardware status
            </h2>
            <dl className="mt-3 divide-y divide-slate-200/70 dark:divide-slate-800/70 text-xs">
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Modem firmware</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100 truncate">{health.modemFirmware}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Dashboard host</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100 truncate">{health.softwareVersion}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Local IP</dt>
                <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{health.localIp}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Storage used</dt>
                <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{health.diskPct}%</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">RF calls (last 20)</dt>
                <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {stats.rfCount} / {stats.sampleCount}
                </dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}
