import { useState } from 'react';
import { PhoneOff, Plus, RefreshCw, Trash2, Unplug } from 'lucide-react';
import type { BmSlot, BrandMeisterDevice, TalkgroupEntry } from '../types/dmr.ts';
import { REFERENCE_TALKGROUPS, resolveTalkgroupName } from '../lib/dmrData.ts';

interface TalkgroupsViewProps {
  talkgroups: TalkgroupEntry[];
  onAddTalkgroup: (entry: TalkgroupEntry) => void;
  onRemoveTalkgroup: (talkgroup: number, slot: BmSlot) => void;
  onSyncTalkgroups: (bmEntries: TalkgroupEntry[]) => void;
  hasBrandMeisterKey: boolean;
  bmDeviceId: string;
}

function formatSlot(slot: BmSlot): string {
  return slot === 0 ? 'Simplex' : `TS${slot}`;
}

export function TalkgroupsView({
  talkgroups,
  onAddTalkgroup,
  onRemoveTalkgroup,
  onSyncTalkgroups,
  hasBrandMeisterKey,
  bmDeviceId,
}: TalkgroupsViewProps) {
  const [tgInput, setTgInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [slot, setSlot] = useState<BmSlot>(0);
  const [tgType, setTgType] = useState<'static' | 'dynamic' | 'favorite'>('static');
  const [dropSlot, setDropSlot] = useState<BmSlot>(0);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const canSyncDevice = /^\d{4,10}$/.test(bmDeviceId);
  const canWriteBm = hasBrandMeisterKey && canSyncDevice;

  const handleSync = async () => {
    if (!canSyncDevice) return;
    setNotice(null);
    setBusyKey('sync');
    try {
      const resp = await fetch(`/api/brandmeister/device?q=${encodeURIComponent(bmDeviceId)}`);
      const data = await resp.json();
      if (!resp.ok) {
        setNotice({ kind: 'err', text: data.error || `Sync failed (${resp.status}).` });
        return;
      }
      const dev = data.device as BrandMeisterDevice;
      const entries: TalkgroupEntry[] = (dev.talkgroups || []).map((t) => ({
        talkgroup: t.talkgroup,
        name: resolveTalkgroupName(t.talkgroup),
        slot: t.slot,
        type: t.type,
        region: 'BrandMeister',
      }));
      onSyncTalkgroups(entries);
      const staticCount = entries.filter((e) => e.type === 'static').length;
      const dynCount = entries.filter((e) => e.type === 'dynamic').length;
      setNotice({
        kind: 'ok',
        text:
          entries.length === 0
            ? `Synced with BrandMeister device ${bmDeviceId}: 0 static or dynamic talkgroups linked (favorites kept).`
            : `Synced device ${bmDeviceId}: ${staticCount} static, ${dynCount} dynamic talkgroups (favorites kept).`,
      });
    } catch {
      setNotice({ kind: 'err', text: 'Could not reach BrandMeister API v2.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDropAction = async (action: 'dropDynamicGroups' | 'dropCallRoute') => {
    if (!canWriteBm) return;
    setNotice(null);
    setBusyKey(action);
    try {
      const resp = await fetch('/api/brandmeister/drop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: bmDeviceId, slot: dropSlot, action }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setNotice({ kind: 'err', text: data.error || `BrandMeister returned status ${resp.status}.` });
        return;
      }
      setNotice({
        kind: 'ok',
        text:
          action === 'dropDynamicGroups'
            ? `Dropped all dynamic talkgroups on ${formatSlot(dropSlot)} for device ${bmDeviceId}.`
            : `Dropped active call route on ${formatSlot(dropSlot)} for device ${bmDeviceId}.`,
      });
    } catch {
      setNotice({ kind: 'err', text: 'Failed to send disconnect command to BrandMeister.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    const num = Number(tgInput.trim());
    if (!Number.isInteger(num) || num < 1 || num > 16777215) {
      setNotice({ kind: 'err', text: 'Enter a valid numeric talkgroup between 1 and 16,777,215.' });
      return;
    }
    const label = nameInput.trim() || resolveTalkgroupName(num);
    const entry: TalkgroupEntry = {
      talkgroup: num,
      name: label,
      slot,
      type: tgType,
      region: 'Saved',
    };

    if (tgType === 'static' && canWriteBm) {
      setBusyKey(`add-${num}-${slot}`);
      try {
        const res = await fetch('/api/brandmeister/talkgroup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId: bmDeviceId, talkgroup: num, slot }),
        });
        if (res.ok) {
          onAddTalkgroup(entry);
          setNotice({ kind: 'ok', text: `Added static TG ${num} (${formatSlot(slot)}) on BrandMeister.` });
          setTgInput('');
          setNameInput('');
        } else {
          const data = await res.json();
          setNotice({ kind: 'err', text: `BrandMeister rejected TG ${num}: ${data.error || res.status}.` });
        }
      } catch {
        setNotice({ kind: 'err', text: 'Could not reach BrandMeister API. Nothing was added.' });
      } finally {
        setBusyKey(null);
      }
      return;
    }

    onAddTalkgroup(entry);
    setNotice({ kind: 'ok', text: `Saved TG ${num} (${label}) on ${formatSlot(slot)}.` });
    setTgInput('');
    setNameInput('');
  };

  const handleRemove = async (tg: TalkgroupEntry) => {
    setNotice(null);
    if (tg.type === 'static' && canWriteBm) {
      setBusyKey(`del-${tg.talkgroup}-${tg.slot}`);
      try {
        const res = await fetch(
          `/api/brandmeister/talkgroup/${encodeURIComponent(bmDeviceId)}/${tg.slot}/${tg.talkgroup}`,
          { method: 'DELETE' },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setNotice({ kind: 'err', text: `Could not disconnect TG ${tg.talkgroup}: ${data.error || res.status}.` });
        } else {
          onRemoveTalkgroup(tg.talkgroup, tg.slot);
          setNotice({ kind: 'ok', text: `Disconnected static TG ${tg.talkgroup} (${formatSlot(tg.slot)}) from BrandMeister.` });
        }
      } catch {
        setNotice({ kind: 'err', text: 'Could not reach BrandMeister API to disconnect talkgroup.' });
      } finally {
        setBusyKey(null);
      }
      return;
    }
    onRemoveTalkgroup(tg.talkgroup, tg.slot);
  };

  const quickAdd = (num: number, name: string, region: string) => {
    const exists = talkgroups.some((t) => t.talkgroup === num);
    if (exists) return;
    onAddTalkgroup({
      talkgroup: num,
      name,
      slot: canWriteBm ? 0 : num < 100 ? 1 : 2,
      type: 'favorite',
      region,
    });
    setNotice({ kind: 'ok', text: `Added TG ${num} (${name}) as a favorite.` });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Talkgroups
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {canWriteBm
              ? `BrandMeister API sync is enabled for device ${bmDeviceId}.`
              : canSyncDevice
                ? `Linked to device ${bmDeviceId} (read-only). Set BRANDMEISTER_API_KEY in .env to add/disconnect talkgroups.`
                : 'Fetch and select your device in Setup to sync directly with BrandMeister.'}
          </p>
        </div>

        {canSyncDevice && (
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => void handleSync()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#10151D] text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyKey === 'sync' ? 'animate-spin' : ''}`} />
            {busyKey === 'sync' ? 'Syncing…' : 'Sync with BrandMeister'}
          </button>
        )}
      </div>

      {/* Live BrandMeister Disconnect Controls */}
      {canWriteBm && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="text-xs text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-100">Quick disconnect</span>
            <span className="mx-2 text-slate-400 dark:text-slate-600" aria-hidden="true">·</span>
            <span>Drops dynamic talkgroups (like TG 4000) or clears an active call without touching static links.</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={dropSlot}
              onChange={(e) => {
                const v = Number(e.target.value);
                setDropSlot(v === 0 ? 0 : v === 1 ? 1 : 2);
              }}
              aria-label="Timeslot for disconnect action"
              className="px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
            >
              <option value={0}>Simplex (0)</option>
              <option value={1}>TS1</option>
              <option value={2}>TS2</option>
            </select>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleDropAction('dropDynamicGroups')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Unplug className="w-3.5 h-3.5" />
              Drop dynamic TGs
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleDropAction('dropCallRoute')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              Drop active call
            </button>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Saved Talkgroups */}
        <section className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] overflow-hidden">
          <form
            onSubmit={handleAdd}
            className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-3"
          >
            <div className="w-28">
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                TG number
              </label>
              <input
                type="number"
                value={tgInput}
                onChange={(e) => setTgInput(e.target.value)}
                placeholder="3100"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
              />
            </div>

            <div className="flex-1 min-w-[150px]">
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Label (optional)
              </label>
              <input
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Auto-fills known talkgroups"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
              />
            </div>

            <div className="w-32">
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Slot
              </label>
              <select
                value={slot}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setSlot(v === 0 ? 0 : v === 1 ? 1 : 2);
                }}
                className="w-full px-2.5 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
              >
                <option value={0}>Simplex (0)</option>
                <option value={1}>TS1</option>
                <option value={2}>TS2</option>
              </select>
            </div>

            <div className="w-28">
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Type
              </label>
              <select
                value={tgType}
                onChange={(e) => setTgType(e.target.value as 'static' | 'dynamic' | 'favorite')}
                className="w-full px-2.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F16] text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500"
              >
                <option value="static">Static</option>
                <option value="dynamic">Dynamic</option>
                <option value="favorite">Favorite</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={busyKey !== null}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add
            </button>
          </form>

          {notice && (
            <div
              className={`px-5 py-2.5 text-xs border-b border-slate-200 dark:border-slate-800 ${
                notice.kind === 'ok'
                  ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/5'
                  : 'text-rose-700 dark:text-rose-400 bg-rose-500/5'
              }`}
            >
              {notice.text}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pl-6 pr-3 font-medium">Talkgroup</th>
                  <th className="py-2.5 px-3 font-medium">Name</th>
                  <th className="py-2.5 px-3 font-medium">Slot</th>
                  <th className="py-2.5 px-3 font-medium">Assignment</th>
                  <th className="py-2.5 pl-3 pr-6 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {talkgroups.map((tg) => {
                  const willDisconnectBm = tg.type === 'static' && canWriteBm;
                  return (
                    <tr key={`${tg.talkgroup}-${tg.slot}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 pl-6 pr-3 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        {tg.talkgroup}
                      </td>
                      <td className="py-3 px-3 text-slate-700 dark:text-slate-300">
                        {tg.name}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {formatSlot(tg.slot)}
                      </td>
                      <td
                        className={`py-3 px-3 capitalize font-medium ${
                          tg.type === 'static'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : tg.type === 'dynamic'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {tg.type}
                      </td>
                      <td className="py-3 pl-3 pr-6 text-right">
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleRemove(tg)}
                          className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 disabled:opacity-40 transition-colors"
                          aria-label={`${willDisconnectBm ? 'Disconnect' : 'Remove'} talkgroup ${tg.talkgroup}`}
                        >
                          {willDisconnectBm ? <Unplug className="w-3.5 h-3.5" /> : <Trash2 className="w-3.5 h-3.5" />}
                          {willDisconnectBm ? 'Disconnect' : 'Remove'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {talkgroups.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 px-6 text-center text-slate-500 dark:text-slate-400">
                      No talkgroups saved yet. Add one above, sync with BrandMeister, or pick from the directory.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Reference Directory */}
        <aside className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pb-3 border-b border-slate-200 dark:border-slate-800">
            Quick directory
          </h2>
          <div className="mt-2 divide-y divide-slate-200/70 dark:divide-slate-800/70">
            {REFERENCE_TALKGROUPS.map((ref) => {
              const saved = talkgroups.some((t) => t.talkgroup === ref.talkgroup);
              return (
                <div key={ref.talkgroup} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {ref.talkgroup}
                      <span className="ml-2 font-sans font-normal text-slate-600 dark:text-slate-400">
                        {ref.name}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-slate-500">{ref.region}</div>
                  </div>
                  <button
                    type="button"
                    disabled={saved}
                    onClick={() => quickAdd(ref.talkgroup, ref.name, ref.region)}
                    className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                  >
                    {saved ? 'Saved' : 'Add'}
                  </button>
                </div>
              );
            })}
          </div>
        </aside>
      </div>
    </div>
  );
}
