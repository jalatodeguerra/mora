import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ProviderCatalogEntry } from '../types';

export interface ModelSelectorProps {
  value: string;
  placeholder?: string;
  allowClear?: boolean;
  providers: ProviderCatalogEntry[];
  onFetchProviderModels: (providerId: string) => void;
  onSelect: (value: string) => void;
}

export interface ModelSelectRowProps extends ModelSelectorProps {
  label: string;
  desc: string;
}

interface PopoverPos {
  left: number;
  top?: number;
  bottom?: number;
  openUp: boolean;
  submenuRight: boolean;
}

const POPOVER_W = 276;
const SUBMENU_W = 268;
const MARGIN = 12;

export function ModelSelector({
  value,
  placeholder,
  allowClear = true,
  providers,
  onFetchProviderModels,
  onSelect,
}: ModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [hoveredProvider, setHoveredProvider] = useState('');
  const [pos, setPos] = useState<PopoverPos>({ left: MARGIN, top: MARGIN, openUp: false, submenuRight: true });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchedProvidersRef = useRef<Set<string>>(new Set());

  const openPopover = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const left = Math.max(MARGIN, Math.min(rect.right - POPOVER_W, window.innerWidth - POPOVER_W - MARGIN));
      const openUp = rect.bottom + 360 > window.innerHeight - MARGIN && rect.top > 240;
      const submenuRight = left + POPOVER_W + 6 + SUBMENU_W <= window.innerWidth - MARGIN;
      setPos({
        left,
        top: openUp ? undefined : rect.bottom + 6,
        bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
        openUp,
        submenuRight,
      });
    }

    setSearch('');
    searchedProvidersRef.current = new Set();

    const slashIdx = value.indexOf('/');
    const valueProv = slashIdx > 0 ? value.slice(0, slashIdx) : '';
    const initialProv =
      providers.find((p) => p.id === valueProv)?.id ?? providers[0]?.id ?? '';
    setHoveredProvider(initialProv);
    if (initialProv) {
      const p = providers.find((x) => x.id === initialProv);
      if (p && !p.loaded && !p.loading) {
        onFetchProviderModels(initialProv);
      }
    }
    setOpen(true);
  };

  const toggle = () => {
    if (open) setOpen(false);
    else openPopover();
  };

  // Auto-fetch configured provider catalogs once when searching
  useEffect(() => {
    if (!open || !search.trim()) return;
    for (const p of providers) {
      if (!p.local && p.hasKey && !p.loaded && !p.loading && !searchedProvidersRef.current.has(p.id)) {
        searchedProvidersRef.current.add(p.id);
        onFetchProviderModels(p.id);
      }
    }
  }, [open, search, providers, onFetchProviderModels]);

  // Outside click, capture-phase Escape, scroll, and resize dismissal
  useEffect(() => {
    if (!open) return;

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };

    const onResize = () => setOpen(false);

    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      setOpen(false);
    };

    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const hoverProvider = (pid: string) => {
    setHoveredProvider(pid);
    const p = providers.find((x) => x.id === pid);
    if (p && !p.loaded && !p.loading) {
      onFetchProviderModels(pid);
    }
  };

  const pick = (nextValue: string) => {
    onSelect(nextValue);
    setOpen(false);
  };

  const trimmedSearch = search.trim();
  const q = trimmedSearch.toLowerCase();
  const anyLoading = providers.some((p) => p.loading);
  const flatMatches = q
    ? providers.flatMap((p) =>
        p.models
          .filter(
            (m) =>
              `${p.id}/${m.id}`.toLowerCase().includes(q) ||
              (m.name || '').toLowerCase().includes(q),
          )
          .map((m) => ({ provider: p.id, id: m.id, value: `${p.id}/${m.id}`, name: m.name })),
      )
    : [];
  const hasExactMatch = flatMatches.some((m) => m.value.toLowerCase() === q);
  const allowCustom = trimmedSearch.includes('/') && !hasExactMatch;
  const activeProvObj = providers.find((p) => p.id === hoveredProvider) ?? null;

  const portalRoot =
    typeof document !== 'undefined'
      ? (document.querySelector('.mora-app') ?? document.body)
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        title={value || placeholder || 'Not set'}
        className="h-8 w-full sm:w-[264px] px-2.5 rounded-lg flex items-center gap-2 text-left cursor-pointer hover:bg-white/5"
        style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
      >
        {value ? (
          <>
            <span
              className="w-4 h-4 rounded shrink-0 flex items-center justify-center text-[11px] font-semibold"
              style={{ background: 'var(--m-raised)', color: 'var(--m-fg)' }}
            >
              {value.slice(0, 1).toUpperCase()}
            </span>
            <span className="m-mono text-[12px] truncate flex-1" style={{ color: 'var(--m-fg)' }}>
              {value}
            </span>
          </>
        ) : (
          <span className="m-mono text-[12px] truncate flex-1" style={{ color: 'var(--m-faint)' }}>
            {placeholder || 'Not set'}
          </span>
        )}
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0"
          style={{ color: 'var(--m-muted)' }}
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>

      {open &&
        portalRoot &&
        createPortal(
          <div
            ref={popoverRef}
            className="fixed w-[276px] rounded-xl m-pop-shadow z-[60]"
            style={{
              left: pos.left,
              top: pos.top,
              bottom: pos.bottom,
              background: 'var(--m-bg)',
              border: '1px solid var(--m-line-strong)',
            }}
          >
            <div
              className="h-9 px-3 flex items-center gap-2"
              style={{ borderBottom: '1px solid var(--m-line)' }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                className="shrink-0"
                style={{ color: 'var(--m-muted)' }}
              >
                <circle cx="7" cy="7" r="4.5" />
                <path d="M10.5 10.5L14 14" strokeLinecap="round" />
              </svg>
              <input
                autoFocus
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (flatMatches.length > 0) {
                      pick(flatMatches[0].value);
                    } else if (trimmedSearch.includes('/')) {
                      pick(trimmedSearch);
                    }
                  }
                }}
                placeholder="Search models…"
                className="w-full min-w-0 bg-transparent text-[13px] outline-none"
                style={{ color: 'var(--m-fg)' }}
              />
              {q && anyLoading && (
                <span className="m-mono text-[11px] shrink-0" style={{ color: 'var(--m-muted)' }}>
                  Loading…
                </span>
              )}
            </div>

            <div className="p-1.5 max-h-72 overflow-y-auto m-scroll">
              {q ? (
                <>
                  {flatMatches.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => pick(m.value)}
                      className="w-full h-8 px-2 rounded-lg flex items-center gap-2 text-left cursor-pointer hover:bg-white/5"
                    >
                      <span className="text-[12px] shrink-0" style={{ color: 'var(--m-muted)' }}>
                        {m.provider}
                      </span>
                      <span className="m-mono text-[12px] truncate" style={{ color: 'var(--m-fg)' }}>
                        {m.id}
                      </span>
                      {m.value === value && (
                        <span className="ml-auto text-[12px]" style={{ color: 'var(--m-accent)' }}>
                          ✓
                        </span>
                      )}
                    </button>
                  ))}
                  {allowCustom && (
                    <button
                      type="button"
                      onClick={() => pick(trimmedSearch)}
                      className="w-full h-8 px-2 rounded-lg flex items-center gap-2 text-left cursor-pointer hover:bg-white/5"
                    >
                      <span className="text-[12px] shrink-0" style={{ color: 'var(--m-muted)' }}>
                        Use custom:
                      </span>
                      <span className="m-mono text-[12px] truncate" style={{ color: 'var(--m-accent)' }}>
                        {trimmedSearch}
                      </span>
                    </button>
                  )}
                  {flatMatches.length === 0 && !allowCustom && (
                    <div className="px-2 py-3 text-[12.5px]" style={{ color: 'var(--m-muted)' }}>
                      No matching models
                    </div>
                  )}
                </>
              ) : providers.length === 0 ? (
                <div className="px-2 py-3 text-[12.5px]" style={{ color: 'var(--m-muted)' }}>
                  Connect to mora acp to browse providers, or type provider/model above.
                </div>
              ) : (
                <div className="space-y-0.5">
                  {providers.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onMouseEnter={() => hoverProvider(p.id)}
                      onClick={() => hoverProvider(p.id)}
                      className="w-full h-8 px-2 rounded-lg flex items-center gap-2 text-[13px] cursor-pointer"
                      style={{
                        background: hoveredProvider === p.id ? 'var(--m-sel)' : 'transparent',
                        color: 'var(--m-fg)',
                      }}
                    >
                      <span
                        className="w-4 h-4 rounded shrink-0 flex items-center justify-center text-[12px] font-semibold"
                        style={{ background: 'var(--m-raised)', color: 'var(--m-fg)' }}
                      >
                        {p.id.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="truncate">{p.id}</span>
                      {!p.hasKey && (
                        <span className="text-[12px] m-mono shrink-0" style={{ color: 'var(--m-faint)' }}>
                          no key
                        </span>
                      )}
                      <span className="ml-auto text-[12px]" style={{ color: 'var(--m-muted)' }}>
                        ›
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {allowClear && value && (
              <div className="p-1.5" style={{ borderTop: '1px solid var(--m-line)' }}>
                <button
                  type="button"
                  onClick={() => pick('')}
                  className="w-full h-7 px-2 rounded-lg text-left text-[12px] cursor-pointer hover:bg-white/5"
                  style={{ color: 'var(--m-muted)' }}
                >
                  Clear (unset)
                </button>
              </div>
            )}

            {!q && activeProvObj && (
              <div
                className={`absolute ${pos.openUp ? 'bottom-0' : 'top-0'} ${
                  pos.submenuRight ? 'left-[calc(100%+6px)]' : 'right-[calc(100%+6px)]'
                } w-[268px] max-h-80 overflow-y-auto m-scroll rounded-xl p-1.5 m-pop-shadow z-[60]`}
                style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
              >
                <div
                  className="px-2 py-1 text-[12px] font-medium flex items-center justify-between"
                  style={{ color: 'var(--m-muted)' }}
                >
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
                        type="button"
                        onClick={() => pick(full)}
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
                        {full === value && (
                          <span style={{ color: 'var(--m-accent)' }}>✓</span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>,
          portalRoot,
        )}
    </>
  );
}

export function ModelSelectRow({ label, desc, ...selectorProps }: ModelSelectRowProps) {
  return (
    <div
      className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
      style={{ borderTop: '1px solid var(--m-line)' }}
    >
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
          {label}
        </div>
        <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
          {desc}
        </div>
      </div>
      <div className="w-full sm:w-auto">
        <ModelSelector {...selectorProps} />
      </div>
    </div>
  );
}
