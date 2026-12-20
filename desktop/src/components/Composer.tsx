import { useEffect, useRef, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { api, isTauri } from '../lib/ipc';
import type { ContextUsage, PromptAttachment, ProviderCatalogEntry, SlashCommand } from '../types';

interface Props {
  modelValue: string;
  providers: ProviderCatalogEntry[];
  slashCommands: SlashCommand[];
  mode: string;
  effort: string;
  running: boolean;
  context: ContextUsage;
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  onCancel: () => void;
  onSelectModel: (value: string) => void;
  onFetchProviderModels: (providerId: string) => void;
  onSelectMode: (modeId: string) => void;
  onSelectEffort: (effort: string) => void;
  onCompact: () => void;
  onToast: (msg: string) => void;
}

const MODE_LABELS: Array<{ id: string; label: string; desc: string }> = [
  { id: 'default', label: 'Default', desc: 'Ask on edits and shell' },
  { id: 'accept_edits', label: 'Accept edits', desc: 'Auto-approve file edits' },
  { id: 'plan', label: 'Plan', desc: 'Read-only planning mode' },
  { id: 'smart', label: 'Smart', desc: 'Tiers + reasoning-blind reviewer' },
];

const EFFORT_LEVELS: Array<{ id: string; label: string }> = [
  { id: 'default', label: 'Default' },
  { id: 'off', label: 'Off' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
];

export function Composer({
  modelValue,
  providers,
  slashCommands,
  mode,
  effort,
  running,
  context,
  onSend,
  onCancel,
  onSelectModel,
  onFetchProviderModels,
  onSelectMode,
  onSelectEffort,
  onCompact,
  onToast,
}: Props) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<PromptAttachment[]>([]);
  const [openMenu, setOpenMenu] = useState<'model' | 'mode' | null>(null);
  const [search, setSearch] = useState('');
  const [hoveredProvider, setHoveredProvider] = useState<string>('');
  const [ctxOpen, setCtxOpen] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const closeTimer = useRef<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const searchedProvidersRef = useRef<Set<string>>(new Set());

  const activeModel = modelValue || 'opencode-go/glm-5.3';
  const shortModel = activeModel.includes('/') ? activeModel.slice(activeModel.indexOf('/') + 1) : activeModel;
  const modeLabel = MODE_LABELS.find((m) => m.id === mode)?.label ?? mode;
  const effortLabel = EFFORT_LEVELS.find((e) => e.id === effort)?.label ?? effort;

  useEffect(() => {
    if (!hoveredProvider && providers.length > 0) setHoveredProvider(providers[0].id);
  }, [hoveredProvider, providers]);

  useEffect(() => {
    if (openMenu !== 'model') {
      searchedProvidersRef.current = new Set();
      return;
    }
    if (!search.trim()) return;
    for (const p of providers) {
      if (!p.local && p.hasKey && !p.loaded && !p.loading && !searchedProvidersRef.current.has(p.id)) {
        searchedProvidersRef.current.add(p.id);
        onFetchProviderModels(p.id);
      }
    }
  }, [openMenu, search, providers, onFetchProviderModels]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  const submit = () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || running) return;
    onSend(trimmed, attachments);
    setText('');
    setAttachments([]);
  };

  const handleAttach = async () => {
    if (!isTauri) {
      onToast('File attachment requires the desktop app');
      return;
    }
    const picked = await openDialog({ multiple: true });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    for (const p of paths) {
      try {
        const res = await api.readAttachmentFile(p);
        setAttachments((prev) => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: res.kind,
            name: res.name,
            mimeType: res.mimeType,
            data: res.data,
            uri: res.uri,
            path: res.path,
          },
        ]);
      } catch (e) {
        onToast(String(e));
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) continue;
        e.preventDefault();
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result ?? '');
          const comma = result.indexOf(',');
          const b64 = comma >= 0 ? result.slice(comma + 1) : '';
          if (!b64) return;
          setAttachments((prev) => [
            ...prev,
            {
              id: `paste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              kind: 'image',
              name: file.name || 'pasted-image.png',
              mimeType: file.type || 'image/png',
              data: b64,
            },
          ]);
        };
        reader.readAsDataURL(file);
      }
    }
  };

  const pct = context.size > 0 ? Math.min(100, Math.round((context.used / context.size) * 100)) : 0;
  const circ = 47.12;
  const dash = ((pct / 100) * circ).toFixed(1);
  const free = Math.max(0, context.size - context.used);
  const totalPrompt = context.inputTokens + context.cacheRead;
  const cacheHitPct = totalPrompt > 0 ? `${Math.round((context.cacheRead / totalPrompt) * 100)}%` : '—';

  const q = search.trim().toLowerCase();
  const slashQuery =
    text.startsWith('/') && !text.includes('\n') && !text.slice(1).includes(' ') && !slashDismissed
      ? text.slice(1).toLowerCase()
      : null;
  const slashMatches =
    slashQuery !== null
      ? slashCommands.filter((c) => c.name.toLowerCase().includes(slashQuery) || c.description.toLowerCase().includes(slashQuery)).slice(0, 10)
      : [];
  const slashOpen = slashQuery !== null && slashMatches.length > 0;
  const safeSlashIndex = slashOpen ? Math.min(slashIndex, slashMatches.length - 1) : 0;

  const pickSlash = (cmd: SlashCommand) => {
    setText(`/${cmd.name} `);
    setSlashDismissed(true);
    setSlashIndex(0);
  };
  const flatMatches = q
    ? providers.flatMap((p) =>
        p.models
          .filter((m) => `${p.id}/${m.id}`.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q))
          .map((m) => ({ provider: p.id, id: m.id, value: `${p.id}/${m.id}`, name: m.name })),
      )
    : [];

  const activeProvObj = providers.find((p) => p.id === hoveredProvider) ?? null;

  const hoverProvider = (pid: string) => {
    setHoveredProvider(pid);
    if (pid !== '__effort__') {
      const p = providers.find((x) => x.id === pid);
      if (p && !p.loaded && !p.loading) {
        onFetchProviderModels(pid);
      }
    }
  };

  const openCtx = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    setCtxOpen(true);
  };
  const scheduleCloseCtx = () => {
    closeTimer.current = window.setTimeout(() => setCtxOpen(false), 140);
  };

  return (
    <div className="m-composer-wrap absolute bottom-0 left-0 right-0 px-5 pt-10 pb-4 pointer-events-none m-overview-pad">
      <div ref={wrapRef} className="max-w-[780px] mx-auto relative pointer-events-auto">
        {/* Neutrino-style Model Picker Popover */}
        {openMenu === 'model' && (
          <div
            className="absolute bottom-[calc(100%+8px)] left-8 w-[276px] rounded-xl m-pop-shadow z-50"
            style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
          >
            <div className="h-9 px-3 flex items-center gap-2" style={{ borderBottom: '1px solid var(--m-line)' }}>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" style={{ color: 'var(--m-muted)' }}>
                <circle cx="7" cy="7" r="4.5" />
                <path d="M10.5 10.5L14 14" strokeLinecap="round" />
              </svg>
              <input
                autoFocus
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search models…"
                className="w-full bg-transparent text-[13px] outline-none"
                style={{ color: 'var(--m-fg)' }}
              />
            </div>

            <div className="p-1.5 max-h-72 overflow-y-auto m-scroll">
              {q ? (
                flatMatches.length > 0 ? (
                  flatMatches.map((m) => (
                    <button
                      key={m.value}
                      onClick={() => {
                        onSelectModel(m.value);
                        setOpenMenu(null);
                      }}
                      className="w-full h-8 px-2 rounded-lg flex items-center gap-2 text-left cursor-pointer hover:bg-white/5"
                    >
                      <span className="text-[12px] shrink-0" style={{ color: 'var(--m-muted)' }}>
                        {m.provider}
                      </span>
                      <span className="m-mono text-[12px] truncate" style={{ color: 'var(--m-fg)' }}>
                        {m.id}
                      </span>
                      {m.value === activeModel && (
                        <span className="ml-auto text-[12px]" style={{ color: 'var(--m-accent)' }}>
                          ✓
                        </span>
                      )}
                    </button>
                  ))
                ) : (
                  <div className="px-2 py-3 text-[12.5px]" style={{ color: 'var(--m-muted)' }}>
                    No matching models
                  </div>
                )
              ) : (
                <>
                  <div className="space-y-0.5">
                    {providers.map((p) => (
                      <button
                        key={p.id}
                        onMouseEnter={() => hoverProvider(p.id)}
                        onClick={() => hoverProvider(p.id)}
                        className="w-full h-8 px-2 rounded-lg flex items-center gap-2 text-[13px] cursor-pointer"
                        style={{
                          background: hoveredProvider === p.id ? 'var(--m-sel)' : 'transparent',
                          color: 'var(--m-fg)',
                        }}
                      >
                        <span className="truncate">{p.id}</span>
                        {!p.hasKey && (
                          <span className="text-[12px] m-mono" style={{ color: 'var(--m-faint)' }}>
                            no key
                          </span>
                        )}
                        <span className="ml-auto text-[12px]" style={{ color: 'var(--m-muted)' }}>
                          ›
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="my-1.5" style={{ borderTop: '1px solid var(--m-line)' }} />
                  <button
                    onMouseEnter={() => hoverProvider('__effort__')}
                    onClick={() => hoverProvider('__effort__')}
                    className="w-full h-8 px-2 rounded-lg flex items-center gap-2 text-[13px] cursor-pointer"
                    style={{
                      background: hoveredProvider === '__effort__' ? 'var(--m-sel)' : 'transparent',
                      color: 'var(--m-fg)',
                    }}
                  >
                    <span>Effort</span>
                    <span className="ml-auto text-[12px] m-mono" style={{ color: 'var(--m-muted)' }}>
                      {effortLabel} ›
                    </span>
                  </button>
                </>
              )}
            </div>

            <div className="px-3 py-2 text-[12px]" style={{ borderTop: '1px solid var(--m-line)', color: 'var(--m-muted)' }}>
              Effort: <span className="m-mono">{effortLabel}</span> · Mode: <span className="m-mono">{mode}</span>
            </div>

            {/* Submenu */}
            {!q && hoveredProvider && (
              <div
                className="absolute bottom-0 left-[calc(100%+6px)] w-[268px] max-h-80 overflow-y-auto m-scroll rounded-xl p-1.5 m-pop-shadow z-50"
                style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
              >
                {hoveredProvider === '__effort__' ? (
                  <>
                    <div className="px-2 py-1 text-[12px] font-medium" style={{ color: 'var(--m-muted)' }}>
                      Reasoning effort
                    </div>
                    {EFFORT_LEVELS.map((lv) => (
                      <button
                        key={lv.id}
                        onClick={() => {
                          onSelectEffort(lv.id);
                          setOpenMenu(null);
                        }}
                        className="w-full h-8 px-2 rounded-lg flex items-center justify-between text-[13px] cursor-pointer hover:bg-white/5"
                        style={{ color: 'var(--m-fg)' }}
                      >
                        <span>{lv.label}</span>
                        {effort === lv.id && <span style={{ color: 'var(--m-accent)' }}>✓</span>}
                      </button>
                    ))}
                  </>
                ) : activeProvObj ? (
                  <>
                    <div className="px-2 py-1 text-[12px] font-medium flex items-center justify-between" style={{ color: 'var(--m-muted)' }}>
                      <span>{activeProvObj.id}</span>
                      {activeProvObj.loading && <span className="m-mono text-[12px]">Loading…</span>}
                    </div>
                    {activeProvObj.error && (
                      <div className="px-2 py-1 text-[12px]" style={{ color: 'var(--m-danger)' }}>
                        {activeProvObj.error}
                      </div>
                    )}
                    {activeProvObj.models.length === 0 && !activeProvObj.loading ? (
                      <div className="px-2 py-2 text-[12px]" style={{ color: 'var(--m-faint)' }}>
                        No models returned.
                      </div>
                    ) : (
                      activeProvObj.models.map((m, idx) => {
                        const full = `${activeProvObj.id}/${m.id}`;
                        return (
                          <button
                            key={full}
                            onClick={() => {
                              onSelectModel(full);
                              setOpenMenu(null);
                            }}
                            className="w-full px-2 py-1.5 rounded-lg flex items-center gap-2 text-left cursor-pointer hover:bg-white/5"
                          >
                            <span className="m-mono text-[12px] w-3 shrink-0" style={{ color: 'var(--m-faint)' }}>
                              {idx < 9 ? idx + 1 : ''}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="m-mono text-[12px] truncate" style={{ color: 'var(--m-fg)' }}>
                                {m.id}
                              </div>
                            </div>
                            {full === activeModel && <span style={{ color: 'var(--m-accent)' }}>✓</span>}
                          </button>
                        );
                      })
                    )}
                  </>
                ) : null}
              </div>
            )}
          </div>
        )}

        {/* Mode Popover */}
        {openMenu === 'mode' && (
          <div
            className="absolute bottom-[calc(100%+8px)] left-36 w-56 rounded-xl p-1.5 m-pop-shadow z-40"
            style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
          >
            {MODE_LABELS.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  onSelectMode(m.id);
                  setOpenMenu(null);
                }}
                className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between text-left cursor-pointer hover:bg-white/5"
              >
                <div>
                  <div className="text-[13px] font-medium" style={{ color: 'var(--m-fg)' }}>
                    {m.label}
                  </div>
                  <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                    {m.desc}
                  </div>
                </div>
                {mode === m.id && <span style={{ color: 'var(--m-accent)' }}>✓</span>}
              </button>
            ))}
          </div>
        )}

        {/* Floating Slash-Command Palette */}
        {slashOpen && (
          <div
            className="absolute bottom-[calc(100%+8px)] left-0 right-0 rounded-xl m-pop-shadow z-50 overflow-hidden"
            style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
          >
            <div className="p-1 max-h-60 overflow-y-auto m-scroll">
              {slashMatches.map((cmd, idx) => {
                const active = idx === safeSlashIndex;
                return (
                  <button
                    key={`${cmd.source}-${cmd.name}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pickSlash(cmd);
                    }}
                    onMouseEnter={() => setSlashIndex(idx)}
                    className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2.5 text-left cursor-pointer"
                    style={{ background: active ? 'var(--m-raised)' : 'transparent' }}
                  >
                    <span className="m-mono text-[12.5px] shrink-0" style={{ color: 'var(--m-fg)' }}>
                      /{cmd.name}
                    </span>
                    <span className="text-[12px] truncate" style={{ color: 'var(--m-muted)' }}>
                      {cmd.description}
                    </span>
                    <span
                      className="ml-auto text-[10.5px] uppercase tracking-wide shrink-0"
                      style={{ color: 'var(--m-faint)' }}
                    >
                      {cmd.source === 'builtin' ? 'app' : 'skill'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Floating Composer Card — NO chips above, NO effort pill, NO Tasks/Subagents pills */}
        <div
          className="rounded-2xl m-shadow p-3 pb-2.5"
          style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
        >
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pb-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="h-6 pl-2 pr-1 rounded-md flex items-center gap-1.5 text-[12px] m-mono"
                  style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)', color: 'var(--m-fg)' }}
                >
                  <span className="truncate max-w-[160px]">{att.name}</span>
                  <button
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                    className="w-4 h-4 rounded flex items-center justify-center cursor-pointer hover:bg-white/10"
                    style={{ color: 'var(--m-muted)' }}
                    aria-label={`Remove ${att.name}`}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            rows={2}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSlashDismissed(false);
              setSlashIndex(0);
            }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (slashOpen) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex((i) => (i + 1) % slashMatches.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  const chosen = slashMatches[safeSlashIndex];
                  if (chosen) {
                    e.preventDefault();
                    if (e.key === 'Enter' && text.trim() === `/${chosen.name}`) {
                      setSlashDismissed(true);
                      submit();
                    } else {
                      pickSlash(chosen);
                    }
                    return;
                  }
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="Ask mora to edit files, run tests, type / for commands, or paste an image… (Enter sends)"
            className="w-full resize-none bg-transparent outline-none text-[14.5px] leading-[1.5] max-h-36 m-scroll"
            style={{ color: 'var(--m-fg)' }}
          />
          <div className="flex items-center gap-1 pt-1.5 flex-wrap">
            <button
              onClick={() => void handleAttach()}
              className="m-btn-icon !w-7 !h-7 !rounded-lg"
              title="Attach file or image"
              aria-label="Attach"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <line x1="8" y1="3" x2="8" y2="13" />
                <line x1="3" y1="8" x2="13" y2="8" />
              </svg>
            </button>

            <button
              onClick={() => setOpenMenu((m) => (m === 'model' ? null : 'model'))}
              className="h-7 px-2 rounded-lg flex items-center gap-1.5 text-[12.5px] cursor-pointer hover:bg-white/5"
              style={{ color: 'var(--m-muted)' }}
              title="Select model & effort"
            >
              <span className="m-mono text-[12px] max-w-[200px] truncate" style={{ color: 'var(--m-fg)' }}>
                {shortModel}
              </span>
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>

            <button
              onClick={() => setOpenMenu((m) => (m === 'mode' ? null : 'mode'))}
              className="h-7 px-2 rounded-lg flex items-center gap-1 text-[12.5px] cursor-pointer hover:bg-white/5"
              style={{ color: 'var(--m-muted)' }}
              title="Permission mode"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
                <path d="M8 1.8l5 2v4c0 3.3-2.2 5.4-5 6.4-2.8-1-5-3.1-5-6.4v-4l5-2z" />
              </svg>
              <span>{modeLabel}</span>
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>

            <div className="flex-1" />

            {/* Context wheel with hoverable Context overview popover */}
            <div
              className="relative hidden sm:flex items-center"
              onMouseEnter={openCtx}
              onMouseLeave={scheduleCloseCtx}
            >
              <div
                tabIndex={0}
                onFocus={openCtx}
                onBlur={scheduleCloseCtx}
                className="h-7 px-2 rounded-lg flex items-center gap-1.5 text-[12px] m-mono cursor-default hover:bg-white/5 outline-none"
                style={{ color: 'var(--m-muted)' }}
                aria-label="Context overview"
              >
                <svg width="15" height="15" viewBox="0 0 20 20">
                  <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.5" />
                  <circle
                    cx="10"
                    cy="10"
                    r="7.5"
                    fill="none"
                    stroke="var(--m-accent)"
                    strokeWidth="2.5"
                    strokeDasharray={`${dash} ${circ}`}
                    strokeLinecap="round"
                    transform="rotate(-90 10 10)"
                  />
                </svg>
                <span>
                  {pct}% · ${context.cost.toFixed(2)}
                </span>
              </div>

              {ctxOpen && (
                <div
                  onMouseEnter={openCtx}
                  onMouseLeave={scheduleCloseCtx}
                  className="absolute bottom-[calc(100%+8px)] right-0 w-[292px] rounded-xl p-3 m-pop-shadow z-50"
                  style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
                >
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="font-medium" style={{ color: 'var(--m-fg)' }}>
                      Context overview
                    </span>
                    <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      {(context.used / 1000).toFixed(1)}k / {(context.size / 1000).toFixed(0)}k{' '}
                      <span style={{ color: 'var(--m-fg)' }}>{pct}%</span>
                    </span>
                  </div>

                  <div className="mt-2.5 h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--m-raised)' }}>
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: 'var(--m-accent)' }} />
                  </div>

                  <div className="mt-2.5 space-y-1 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span style={{ color: 'var(--m-muted)' }}>Used</span>
                      <span className="m-mono" style={{ color: 'var(--m-fg)' }}>
                        {(context.used / 1000).toFixed(1)}k tokens
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span style={{ color: 'var(--m-muted)' }}>Free</span>
                      <span className="m-mono" style={{ color: 'var(--m-faint)' }}>
                        {(free / 1000).toFixed(1)}k tokens
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span style={{ color: 'var(--m-muted)' }}>Prompt cache</span>
                      <span className="m-mono">
                        <span style={{ color: 'var(--m-add)' }}>{cacheHitPct}</span>{' '}
                        <span style={{ color: 'var(--m-faint)' }}>· {context.routing}</span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span style={{ color: 'var(--m-muted)' }}>Session tokens</span>
                      <span className="m-mono" style={{ color: 'var(--m-fg)' }}>
                        in {(context.inputTokens / 1000).toFixed(1)}k · out {(context.outputTokens / 1000).toFixed(1)}k
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span style={{ color: 'var(--m-muted)' }}>Session spend</span>
                      <span className="m-mono" style={{ color: 'var(--m-fg)' }}>
                        ${context.cost.toFixed(4)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5 pt-2.5 flex items-center justify-between" style={{ borderTop: '1px solid var(--m-line)' }}>
                    <span className="text-[12px]" style={{ color: 'var(--m-faint)' }}>
                      Notice at 75%
                    </span>
                    <button
                      onClick={() => {
                        onCompact();
                        setCtxOpen(false);
                      }}
                      className="h-6 px-2.5 rounded-md text-[12px] font-medium cursor-pointer hover:bg-white/5"
                      style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                    >
                      Compact
                    </button>
                  </div>
                </div>
              )}
            </div>

            {running ? (
              <button
                onClick={onCancel}
                className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
                style={{ background: 'var(--m-fg)', color: 'var(--m-bg)' }}
                title="Stop (Esc)"
                aria-label="Stop"
              >
                <span className="w-2.5 h-2.5 rounded-[2px]" style={{ background: 'currentColor' }} />
              </button>
            ) : (
              <button
                onClick={submit}
                disabled={!text.trim() && attachments.length === 0}
                className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer transition-opacity disabled:opacity-35"
                style={{ background: 'var(--m-accent)', color: 'var(--m-on-accent)' }}
                title="Send message"
                aria-label="Send message"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 12.5V3.5M4 7.2L8 3.2l4 4" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
