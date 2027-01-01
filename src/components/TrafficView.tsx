import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import type { CallRecord, UserPreferences } from '../types/dmr.ts';
import { exportCallsToCsv, formatClockTime, formatDuration, formatRssi, formatTarget } from '../lib/dmrData.ts';

interface TrafficViewProps {
  calls: CallRecord[];
  prefs: UserPreferences;
  onInspectCall: (call: CallRecord) => void;
  onOpenLookup: (query?: string) => void;
}

export function TrafficView({ calls, prefs, onInspectCall, onOpenLookup }: TrafficViewProps) {
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'RF' | 'Net'>('all');
  const [slotFilter, setSlotFilter] = useState<'all' | '1' | '2'>('all');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return calls.filter((c) => {
      if (sourceFilter !== 'all' && c.source !== sourceFilter) return false;
      if (slotFilter !== 'all' && String(c.slot) !== slotFilter) return false;
      if (!q) return true;
      return (
        c.callsign.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.location.toLowerCase().includes(q) ||
        String(c.talkgroup).includes(q) ||
        (c.target ? c.target.toLowerCase().includes(q) : false) ||
        c.talkgroupName.toLowerCase().includes(q) ||
        String(c.dmrId).includes(q)
      );
    });
  }, [calls, search, sourceFilter, slotFilter]);

  const isMyCall = (callsign: string) =>
    Boolean(prefs.myCallsign.trim()) && callsign.toUpperCase() === prefs.myCallsign.trim().toUpperCase();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Traffic log
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Filter recent RF and network voice headers, inspect stations, or export your session log.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onOpenLookup(search.trim())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" />
            RadioID lookup
          </button>
          <button
            type="button"
            onClick={() => exportCallsToCsv(filtered)}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by callsign, name, location, or TG…"
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-sky-500 outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-[#10151D] border border-slate-200 dark:border-slate-800">
            {(['all', 'RF', 'Net'] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setSourceFilter(opt)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  sourceFilter === opt
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt === 'all' ? 'All sources' : opt}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-[#10151D] border border-slate-200 dark:border-slate-800">
            {(['all', '1', '2'] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setSlotFilter(opt)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  slotFilter === opt
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt === 'all' ? 'All slots' : `TS${opt}`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Table */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] overflow-hidden">
        <div className="px-6 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-mono tabular-nums">
            Showing {filtered.length} of {calls.length} calls
          </span>
          <span>Click any row to open RadioID lookup</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pl-6 pr-3 font-medium">Time</th>
                <th className="py-2.5 px-3 font-medium">Callsign</th>
                <th className="py-2.5 px-3 font-medium hidden md:table-cell">DMR ID</th>
                <th className="py-2.5 px-3 font-medium hidden sm:table-cell">Operator</th>
                <th className="py-2.5 px-3 font-medium">Target</th>
                <th className="py-2.5 px-3 font-medium">Slot</th>
                <th className="py-2.5 px-3 font-medium">Source</th>
                <th className="py-2.5 px-3 font-medium text-right">Duration</th>
                <th className="py-2.5 px-3 font-medium text-right">BER</th>
                <th className="py-2.5 px-3 font-medium text-right hidden lg:table-cell">RSSI</th>
                <th className="py-2.5 pl-3 pr-6 font-medium text-right hidden lg:table-cell">Loss</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {filtered.map((c) => {
                const mine = isMyCall(c.callsign);
                const highBer = c.ber > prefs.berAlertThreshold;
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
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 dark:text-slate-400 hidden md:table-cell whitespace-nowrap">
                      {c.dmrId || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 hidden sm:table-cell truncate max-w-[220px]">
                      {c.name} · {c.location}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{formatTarget(c)}</span>
                      {c.talkgroupName && (
                        <span className="ml-1.5 text-slate-500 dark:text-slate-400 hidden xl:inline">
                          {c.talkgroupName}
                        </span>
                      )}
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
                      className={`py-2.5 px-3 font-mono tabular-nums text-right whitespace-nowrap ${
                        highBer
                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {c.ber.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-500 dark:text-slate-400 hidden lg:table-cell whitespace-nowrap">
                      {formatRssi(c.rssi)}
                    </td>
                    <td className="py-2.5 pl-3 pr-6 font-mono tabular-nums text-right text-slate-500 dark:text-slate-400 hidden lg:table-cell whitespace-nowrap">
                      {c.loss.toFixed(1)}%
                    </td>
                  </tr>
                );
              })}

              {filtered.length === 0 && (
                <tr>
                  <td colSpan={11} className="py-12 px-6 text-center text-sm text-slate-500 dark:text-slate-400">
                    No calls match your current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
