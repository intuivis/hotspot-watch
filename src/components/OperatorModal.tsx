import { useEffect, useState } from 'react';
import { ExternalLink, Search, X } from 'lucide-react';
import type { CallRecord, RadioIdUser } from '../types/dmr.ts';
import { formatClockTime, formatDuration, formatRssi, formatTarget, sanitizeCallsign } from '../lib/dmrData.ts';

interface OperatorModalProps {
  query: string;
  record: CallRecord | null;
  onClose: () => void;
}

export function OperatorModal({ query, record, onClose }: OperatorModalProps) {
  const [searchTerm, setSearchTerm] = useState(query);
  const [results, setResults] = useState<RadioIdUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cached, setCached] = useState(false);

  const runLookup = async (raw: string) => {
    const cleaned = raw.trim().toUpperCase();
    if (!cleaned) return;
    setLoading(true);
    setError(null);
    setResults([]);
    try {
      const resp = await fetch(`/api/lookup/dmr?q=${encodeURIComponent(cleaned)}`);
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Lookup failed.');
        return;
      }
      setResults(Array.isArray(data.results) ? data.results : []);
      setCached(Boolean(data.cached));
    } catch {
      setError('Network error while contacting RadioID lookup service.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSearchTerm(query);
    if (query.trim()) {
      void runLookup(query);
    }
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const safeCall = sanitizeCallsign(record?.callsign || searchTerm);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="operator-modal-title"
    >
      <div
        className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] text-slate-900 dark:text-slate-100 p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 id="operator-modal-title" className="text-lg font-semibold tracking-tight">
              Station Lookup
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Query the live RadioID DMR directory by callsign or numeric ID.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 -mr-2 -mt-1 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
            aria-label="Close station lookup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          className="mt-4 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void runLookup(searchTerm);
          }}
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value.toUpperCase())}
              placeholder="Callsign (e.g. W1AW) or DMR ID"
              className="w-full pl-9 pr-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-sky-500 outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !searchTerm.trim()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {loading ? 'Searching…' : 'Search'}
          </button>
        </form>

        {record && (
          <div className="mt-5 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-baseline justify-between gap-4">
              <div className="font-mono text-xl font-semibold tracking-tight">{record.callsign}</div>
              <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {formatClockTime(record.timestamp)} · {formatDuration(record.durationSec)}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
              <span>ID {record.dmrId || '—'}</span>
              <span aria-hidden="true">·</span>
              <span>{formatTarget(record)} {record.talkgroupName}</span>
              <span aria-hidden="true">·</span>
              <span>TS{record.slot}</span>
              <span aria-hidden="true">·</span>
              <span>{record.source}</span>
              <span aria-hidden="true">·</span>
              <span>BER {record.ber.toFixed(2)}%</span>
              <span aria-hidden="true">·</span>
              <span>RSSI {formatRssi(record.rssi)}</span>
            </div>
          </div>
        )}

        <div className="mt-5 min-h-[120px]">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">RadioID Information</span>
            {cached && <span className="text-[11px] text-slate-400">Cached</span>}
          </div>

          {loading && (
            <div className="py-6 text-sm text-slate-500 dark:text-slate-400">Querying radioid.net…</div>
          )}

          {!loading && error && (
            <div className="py-4 px-3 rounded-lg border border-rose-500/30 bg-rose-500/5 text-sm text-rose-600 dark:text-rose-400">
              {error}
            </div>
          )}

          {!loading && !error && results.length === 0 && (
            <div className="py-6 text-sm text-slate-500 dark:text-slate-400">
              No directory record found for this query.
            </div>
          )}

          {!loading && !error && results.length > 0 && (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
              {results.slice(0, 4).map((u) => (
                <div key={u.id} className="py-3 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {u.callsign}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {u.id}
                      </span>
                    </div>
                    <div className="mt-0.5 text-sm text-slate-700 dark:text-slate-300 truncate">
                      {[u.fname, u.surname].filter(Boolean).join(' ') || 'Unnamed operator'}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {[u.city, u.state, u.country].filter(Boolean).join(', ') || 'Location unlisted'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <a
                      href={`https://radioid.net/database/view?callsign=${encodeURIComponent(sanitizeCallsign(u.callsign))}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                    >
                      RadioID
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href={`https://www.qrz.com/db/${encodeURIComponent(sanitizeCallsign(u.callsign))}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                    >
                      QRZ
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between gap-3 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
