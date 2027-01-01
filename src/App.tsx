import { useCallback, useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import type {
  AppView,
  BmSlot,
  BrandMeisterDevice,
  CallRecord,
  FeedMode,
  HotspotState,
  ServerWsMessage,
  SetupInfo,
  TalkgroupEntry,
  UserPreferences,
} from './types/dmr.ts';
import { DEFAULT_TALKGROUPS, playAudioCue } from './lib/dmrData.ts';
import { OverviewView } from './components/OverviewView.tsx';
import { TrafficView } from './components/TrafficView.tsx';
import { TalkgroupsView } from './components/TalkgroupsView.tsx';
import { SetupView } from './components/SetupView.tsx';
import { OperatorModal } from './components/OperatorModal.tsx';

const PREFS_KEY = 'hotspot-watch:prefs:v1';
const TG_KEY = 'hotspot-watch:talkgroups:v1';
const BM_DEVICE_KEY = 'hotspot-watch:bm-device-id:v1';
const BM_DEVICE_DATA_KEY = 'hotspot-watch:bm-device:v1';

const DEFAULT_PREFS: UserPreferences = {
  myCallsign: '',
  myDmrId: '',
  tempUnit: 'C',
  berAlertThreshold: 2.0,
  audioCueEnabled: false,
  theme: 'dark',
};

function loadPrefs(): UserPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return DEFAULT_PREFS;
  }
}

function loadTalkgroups(): TalkgroupEntry[] {
  try {
    const raw = localStorage.getItem(TG_KEY);
    if (!raw) return DEFAULT_TALKGROUPS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : DEFAULT_TALKGROUPS;
  } catch {
    return DEFAULT_TALKGROUPS;
  }
}

function loadBmDevice(): BrandMeisterDevice | null {
  try {
    const raw = localStorage.getItem(BM_DEVICE_DATA_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BrandMeisterDevice;
    return parsed && typeof parsed.id === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [view, setView] = useState<AppView>('overview');
  const [hotspot, setHotspot] = useState<HotspotState | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const [prefs, setPrefs] = useState<UserPreferences>(loadPrefs);
  const [talkgroups, setTalkgroups] = useState<TalkgroupEntry[]>(loadTalkgroups);
  const [bmDeviceId, setBmDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem(BM_DEVICE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [bmDevice, setBmDevice] = useState<BrandMeisterDevice | null>(loadBmDevice);
  const [bmQuery, setBmQuery] = useState<string>(() => {
    const p = loadPrefs();
    return p.myDmrId || p.myCallsign || '';
  });
  const [setupInfo, setSetupInfo] = useState<SetupInfo | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [lookupState, setLookupState] = useState<{ open: boolean; query: string; record: CallRecord | null }>({
    open: false,
    query: '',
    record: null,
  });

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  // Close mobile menu on Escape
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  // Apply Tailwind v4 `.dark` class cleanly to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (prefs.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors
    }
  }, [prefs]);

  useEffect(() => {
    try {
      localStorage.setItem(TG_KEY, JSON.stringify(talkgroups));
    } catch {
      // Ignore
    }
  }, [talkgroups]);

  useEffect(() => {
    try {
      if (bmDeviceId) localStorage.setItem(BM_DEVICE_KEY, bmDeviceId);
    } catch {
      // Ignore
    }
  }, [bmDeviceId]);

  useEffect(() => {
    try {
      if (bmDevice) {
        localStorage.setItem(BM_DEVICE_DATA_KEY, JSON.stringify(bmDevice));
      } else {
        localStorage.removeItem(BM_DEVICE_DATA_KEY);
      }
    } catch {
      // Ignore
    }
  }, [bmDevice]);

  const fetchSetupInfo = useCallback(async () => {
    try {
      const resp = await fetch('/api/hotspot/setup-info');
      if (resp.ok) {
        setSetupInfo((await resp.json()) as SetupInfo);
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  // Initial REST hydrate + auto-reconnecting WebSocket subscription
  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const loadInitial = async () => {
      try {
        const resp = await fetch('/api/hotspot/state');
        if (resp.ok && active) {
          setHotspot((await resp.json()) as HotspotState);
        }
      } catch {
        // WebSocket will hydrate once connected
      }
    };

    const connect = () => {
      if (!active) return;
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${wsProto}//${window.location.host}/ws`);

      ws.onopen = () => {
        if (active) setWsConnected(true);
      };

      ws.onmessage = (event) => {
        if (!active) return;
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(event.data) as ServerWsMessage;
        } catch {
          return;
        }

        if (msg.type === 'state:init') {
          setHotspot(msg.payload);
          return;
        }

        if (pausedRef.current && msg.type !== 'mode:changed' && msg.type !== 'health') {
          return;
        }

        if (msg.type === 'mode:changed') {
          setHotspot((prev) => (prev ? { ...prev, mode: msg.payload.mode } : prev));
        } else if (msg.type === 'call:start') {
          if (prefsRef.current.audioCueEnabled) {
            if (msg.payload.active.ber > prefsRef.current.berAlertThreshold) {
              playAudioCue('alert');
            } else if (msg.payload.active.source === 'RF') {
              playAudioCue('tx');
            }
          }
          setHotspot((prev) =>
            prev
              ? {
                  ...prev,
                  radioState: msg.payload.radioState,
                  active: msg.payload.active,
                }
              : prev,
          );
        } else if (msg.type === 'call:update') {
          setHotspot((prev) =>
            prev ? { ...prev, active: msg.payload.active } : prev,
          );
        } else if (msg.type === 'call:end') {
          setHotspot((prev) => {
            if (!prev) return prev;
            const exists = prev.recentCalls.some((c) => c.id === msg.payload.record.id);
            const recentCalls = exists
              ? prev.recentCalls
              : [msg.payload.record, ...prev.recentCalls].slice(0, 180);
            return {
              ...prev,
              radioState: 'idle',
              active: null,
              recentCalls,
            };
          });
        } else if (msg.type === 'telemetry') {
          setHotspot((prev) => {
            if (!prev) return prev;
            const next = [...prev.telemetry, msg.payload.point];
            if (next.length > 90) next.splice(0, next.length - 90);
            return { ...prev, telemetry: next };
          });
        } else if (msg.type === 'health') {
          setHotspot((prev) =>
            prev
              ? {
                  ...prev,
                  health: msg.payload.health,
                  lastIngestAt: msg.payload.lastIngestAt,
                  ingestCount: msg.payload.ingestCount,
                }
              : prev,
          );
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setWsConnected(false);
        reconnectTimer = window.setTimeout(connect, 2000);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    void loadInitial();
    void fetchSetupInfo();
    connect();

    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [fetchSetupInfo]);

  const handleSwitchMode = async (mode: FeedMode) => {
    const resp = await fetch('/api/hotspot/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    if (resp.ok) {
      setHotspot((prev) => (prev ? { ...prev, mode } : prev));
    }
  };

  const handleUpdatePrefs = (patch: Partial<UserPreferences>) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
  };

  const handleAddTalkgroup = (entry: TalkgroupEntry) => {
    setTalkgroups((prev) => {
      const filtered = prev.filter((t) => !(t.talkgroup === entry.talkgroup && t.slot === entry.slot));
      return [entry, ...filtered];
    });
  };

  const handleRemoveTalkgroup = (tg: number, slot: BmSlot) => {
    setTalkgroups((prev) => prev.filter((t) => !(t.talkgroup === tg && t.slot === slot)));
  };

  const handleSyncTalkgroups = (bmEntries: TalkgroupEntry[]) => {
    setTalkgroups((prev) => {
      const favorites = prev.filter((t) => t.type === 'favorite');
      const map = new Map<string, TalkgroupEntry>();
      for (const fav of favorites) map.set(`${fav.talkgroup}-${fav.slot}`, fav);
      for (const item of bmEntries) map.set(`${item.talkgroup}-${item.slot}`, item);
      return Array.from(map.values());
    });
  };

  const handleImportTalkgroups = (entries: TalkgroupEntry[], deviceId: string) => {
    setBmDeviceId(deviceId);
    handleSyncTalkgroups(entries);
  };

  const openCallLookup = (call: CallRecord) => {
    setLookupState({ open: true, query: call.callsign, record: call });
  };

  const openQuickLookup = (query = '') => {
    setLookupState({ open: true, query, record: null });
  };

  const navItems: Array<{ id: AppView; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'traffic', label: 'Traffic' },
    { id: 'talkgroups', label: 'Talkgroups' },
    { id: 'setup', label: 'Setup' },
  ];

  return (
    <div className="min-h-screen bg-[#F5F7FA] dark:bg-[#090C11] text-slate-900 dark:text-[#E6ECF5] transition-colors">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800/90 bg-white/95 dark:bg-[#090C11]/95 backdrop-blur-sm">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-6">
          {/* Brand wordmark */}
          <button
            type="button"
            onClick={() => {
              setView('overview');
              setMobileMenuOpen(false);
            }}
            className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0 hover:opacity-80 transition-opacity"
          >
            Hotspot Watch
          </button>

          {/* Desktop nav links */}
          <nav className="hidden sm:flex items-center gap-7" aria-label="Primary navigation">
            {navItems.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    active
                      ? 'border-sky-500 text-slate-900 dark:text-slate-50'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Mobile hamburger button */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((open) => !open)}
            className="sm:hidden inline-flex items-center justify-center p-2 -mr-2 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-50 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors shrink-0"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>

        {/* Mobile dropdown navigation */}
        {mobileMenuOpen && (
          <nav
            className="sm:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#090C11] px-4 py-2"
            aria-label="Mobile navigation"
          >
            <div className="flex flex-col divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {navItems.map((item) => {
                const active = view === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setView(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`py-3 text-left text-sm font-medium transition-colors ${
                      active
                        ? 'text-sky-600 dark:text-sky-400'
                        : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-50'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </header>

      <main className="max-w-[1320px] mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {!hotspot ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#10151D] p-12 text-center">
            <div className="text-sm text-slate-600 dark:text-slate-400">
              Connecting to hotspot telemetry stream…
            </div>
          </div>
        ) : view === 'overview' ? (
          <OverviewView
            hotspot={hotspot}
            wsConnected={wsConnected}
            paused={paused}
            onTogglePause={() => setPaused((p) => !p)}
            prefs={prefs}
            onToggleTheme={() => handleUpdatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
            onInspectCall={openCallLookup}
            onOpenLookup={openQuickLookup}
            onNavigate={setView}
          />
        ) : view === 'traffic' ? (
          <TrafficView
            calls={hotspot.recentCalls}
            prefs={prefs}
            onInspectCall={openCallLookup}
            onOpenLookup={openQuickLookup}
          />
        ) : view === 'talkgroups' ? (
          <TalkgroupsView
            talkgroups={talkgroups}
            onAddTalkgroup={handleAddTalkgroup}
            onRemoveTalkgroup={handleRemoveTalkgroup}
            onSyncTalkgroups={handleSyncTalkgroups}
            hasBrandMeisterKey={Boolean(setupInfo?.hasBrandMeisterKey)}
            bmDeviceId={bmDeviceId}
          />
        ) : (
          <SetupView
            hotspot={hotspot}
            setupInfo={setupInfo}
            onRefreshSetup={() => void fetchSetupInfo()}
            onSwitchMode={handleSwitchMode}
            prefs={prefs}
            onUpdatePrefs={handleUpdatePrefs}
            onImportTalkgroups={handleImportTalkgroups}
            bmDeviceId={bmDeviceId}
            bmDevice={bmDevice}
            onSetBmDevice={setBmDevice}
            bmQuery={bmQuery}
            onSetBmQuery={setBmQuery}
          />
        )}
      </main>

      {lookupState.open && (
        <OperatorModal
          query={lookupState.query}
          record={lookupState.record}
          onClose={() => setLookupState({ open: false, query: '', record: null })}
        />
      )}
    </div>
  );
}
