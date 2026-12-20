import { useEffect, useState } from 'react';
import { ModelSelectRow } from './ModelSelectRow';
import type { MemoryNote, ProviderCatalogEntry, WorkspaceResources } from '../types';

interface Props {
  open: boolean;
  initialPage: string;
  theme: 'dark' | 'light';
  accent: 'blue' | 'violet';
  config: Record<string, unknown>;
  providers: ProviderCatalogEntry[];
  memories: MemoryNote[];
  resources: WorkspaceResources;
  activeProjectPath: string;
  onClose: () => void;
  onSetTheme: (t: 'dark' | 'light') => void;
  onSetAccent: (a: 'blue' | 'violet') => void;
  onUpdateConfig: (keyPath: string[], value: unknown) => void;
  onFetchProviderModels: (providerId: string) => void;
  onSetProviderKey: (providerId: string, apiKey: string) => Promise<void>;
  onRemoveProviderKey: (providerId: string) => Promise<void>;
  onSetProjectTrust: (trusted: boolean) => Promise<void>;
  onAddMemory: (scope: 'project' | 'global', content: string) => void;
  onDeleteMemory: (scope: string, id: string) => void;
}

const PAGES = [
  { id: 'appearance', label: 'Appearance', keywords: 'theme dark light accent violet blue' },
  { id: 'providers', label: 'Providers', keywords: 'opencode command code openrouter ollama key auth' },
  { id: 'models', label: 'Models', keywords: 'glm deepseek advisor role thinking effort vision review smol' },
  { id: 'permissions', label: 'Permissions', keywords: 'smart bypass sandbox allow deny approval limits' },
  { id: 'memory', label: 'Memory', keywords: 'notes suggestions scope global project reflect' },
  { id: 'orchestrator', label: 'Orchestrator', keywords: 'planner executor handoff review' },
  { id: 'mcp', label: 'MCP & Skills', keywords: 'servers tools skills trust' },
];

const THINKING_ROLES = ['model', 'planner', 'executor', 'advisor', 'approval', 'subagents', 'review'];
const THINKING_LEVELS = ['default', 'off', 'low', 'medium', 'high'];

function ConfigInputRow({
  label,
  desc,
  value,
  placeholder,
  onSave,
}: {
  label: string;
  desc: string;
  value: string;
  placeholder?: string;
  onSave: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  const dirty = draft.trim() !== value.trim();

  return (
    <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3" style={{ borderTop: '1px solid var(--m-line)' }}>
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
          {label}
        </div>
        <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
          {desc}
        </div>
      </div>
      <div className="flex items-center gap-1.5 w-full sm:w-auto">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && dirty) onSave(draft.trim());
          }}
          placeholder={placeholder}
          className="flex-1 sm:w-56 h-8 px-2.5 rounded-lg m-mono text-[12px] outline-none"
          style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
        />
        <button
          onClick={() => onSave(draft.trim())}
          disabled={!dirty}
          className="h-8 px-2.5 rounded-lg text-[12px] font-medium cursor-pointer disabled:opacity-35"
          style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
        >
          Save
        </button>
      </div>
    </div>
  );
}

export function SettingsView({
  open,
  initialPage,
  theme,
  accent,
  config,
  providers,
  memories,
  resources,
  activeProjectPath,
  onClose,
  onSetTheme,
  onSetAccent,
  onUpdateConfig,
  onFetchProviderModels,
  onSetProviderKey,
  onRemoveProviderKey,
  onSetProjectTrust,
  onAddMemory,
  onDeleteMemory,
}: Props) {
  const [page, setPage] = useState(initialPage || 'appearance');
  const [search, setSearch] = useState('');
  const [editingKeyFor, setEditingKeyFor] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [pendingBypass, setPendingBypass] = useState(false);
  const [memFilter, setMemFilter] = useState<'all' | 'project' | 'global'>('all');
  const [newNote, setNewNote] = useState('');
  const [newScope, setNewScope] = useState<'project' | 'global'>('project');

  useEffect(() => {
    if (open && initialPage) setPage(initialPage);
  }, [open, initialPage]);

  if (!open) return null;

  const q = search.trim().toLowerCase();
  const filteredPages = PAGES.filter(
    (p) => !q || p.label.toLowerCase().includes(q) || p.keywords.includes(q),
  );

  const memCfg = (config.memory as Record<string, unknown> | undefined) ?? {};
  const reflectMode = String(memCfg.reflect ?? 'suggest');
  const permCfg = (config.permissions as Record<string, unknown> | undefined) ?? {};
  const permMode = String(permCfg.mode ?? 'smart');
  const sandboxCfg = (config.sandbox as Record<string, unknown> | undefined) ?? {};
  const limitsCfg = (config.limits as Record<string, unknown> | undefined) ?? {};
  const advisorCfg = (config.advisor as Record<string, unknown> | undefined) ?? {};
  const approvalCfg = (config.approval as Record<string, unknown> | undefined) ?? {};
  const reviewCfg = (config.review as Record<string, unknown> | undefined) ?? {};
  const visionCfg = (config.vision as Record<string, unknown> | undefined) ?? {};
  const modelsCfg = (config.models as Record<string, unknown> | undefined) ?? {};
  const thinkingCfg = (config.thinking as Record<string, unknown> | undefined) ?? {};
  const orchCfg = (config.orchestrator as Record<string, unknown> | undefined) ?? {};

  const filteredMemories = memories.filter((n) => memFilter === 'all' || n.scope === memFilter);

  const saveKey = async (providerId: string) => {
    const val = keyDraft.trim();
    if (!val) return;
    await onSetProviderKey(providerId, val);
    setKeyDraft('');
    setEditingKeyFor(null);
  };

  return (
    <section className="absolute inset-0 z-40 flex overflow-hidden" style={{ background: 'var(--m-bg)' }}>
      <aside
        className="w-[260px] shrink-0 flex flex-col min-h-0 p-2.5 gap-2"
        style={{ background: 'var(--m-sidebar)', borderRight: '1px solid var(--m-line)' }}
      >
        <button
          onClick={onClose}
          className="h-8 px-2.5 rounded-lg flex items-center gap-2 text-[13.5px] cursor-pointer hover:bg-white/5"
          style={{ color: 'var(--m-muted)' }}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10 3.5L5.5 8 10 12.5" />
          </svg>
          <span>Back</span>
          <span className="ml-auto text-[12px] m-mono" style={{ color: 'var(--m-faint)' }}>
            Esc
          </span>
        </button>

        <div
          className="h-[34px] px-2.5 rounded-lg flex items-center gap-2"
          style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
        >
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search settings"
            className="w-full bg-transparent outline-none text-[13px]"
            style={{ color: 'var(--m-fg)' }}
          />
        </div>

        <div className="flex-1 overflow-y-auto m-scroll space-y-0.5 pt-1">
          {filteredPages.length === 0 ? (
            <div className="px-2.5 py-2 text-[12.5px]" style={{ color: 'var(--m-muted)' }}>
              No settings found
            </div>
          ) : (
            filteredPages.map((p) => (
              <button
                key={p.id}
                onClick={() => setPage(p.id)}
                className="w-full h-8 px-2.5 rounded-lg flex items-center text-[13.5px] cursor-pointer"
                style={{
                  background: page === p.id ? 'var(--m-sel)' : 'transparent',
                  color: page === p.id ? 'var(--m-fg)' : 'var(--m-muted)',
                  fontWeight: page === p.id ? 500 : 400,
                }}
              >
                {p.label}
              </button>
            ))
          )}
        </div>
      </aside>

      <div className="flex-1 min-w-0 overflow-y-auto m-scroll p-6 sm:p-8" style={{ background: 'var(--m-bg)' }}>
        <div className="max-w-[640px] space-y-6">
          {page === 'appearance' && (
            <>
              <h1 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
                Appearance
              </h1>
              <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      Theme
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      Blend charcoal dark or warm light surface.
                    </div>
                  </div>
                  <div className="p-0.5 rounded-lg flex items-center" style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line)' }}>
                    {(['dark', 'light'] as const).map((t) => (
                      <button
                        key={t}
                        onClick={() => onSetTheme(t)}
                        className="h-6 px-3 rounded-md text-[12px] font-medium capitalize cursor-pointer"
                        style={{
                          background: theme === t ? 'var(--m-sel)' : 'transparent',
                          color: theme === t ? 'var(--m-fg)' : 'var(--m-muted)',
                        }}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="px-4 py-3.5 flex items-center justify-between gap-4" style={{ borderTop: '1px solid var(--m-line)' }}>
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      Accent
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      Neutrino blue or mora neon blackberry violet.
                    </div>
                  </div>
                  <div className="p-0.5 rounded-lg flex items-center" style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line)' }}>
                    <button
                      onClick={() => onSetAccent('blue')}
                      className="h-6 px-3 rounded-md text-[12px] font-medium cursor-pointer"
                      style={{
                        background: accent === 'blue' ? 'var(--m-sel)' : 'transparent',
                        color: accent === 'blue' ? 'var(--m-fg)' : 'var(--m-muted)',
                      }}
                    >
                      Blue
                    </button>
                    <button
                      onClick={() => onSetAccent('violet')}
                      className="h-6 px-3 rounded-md text-[12px] font-medium cursor-pointer"
                      style={{
                        background: accent === 'violet' ? 'var(--m-sel)' : 'transparent',
                        color: accent === 'violet' ? 'var(--m-fg)' : 'var(--m-muted)',
                      }}
                    >
                      Mora Violet
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {page === 'providers' && (
            <>
              <div>
                <h1 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
                  Providers
                </h1>
                <p className="text-[13px] mt-1" style={{ color: 'var(--m-muted)' }}>
                  API keys are write-only and saved directly to <span className="m-mono">auth.json</span> with restricted permissions.
                </p>
              </div>
              <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                {providers.length === 0 ? (
                  <div className="p-4 text-[13px]" style={{ color: 'var(--m-muted)' }}>
                    Connect to <span className="m-mono">mora acp</span> to list configured providers.
                  </div>
                ) : (
                  providers.map((p, i) => {
                    const editing = editingKeyFor === p.id;
                    return (
                      <div key={p.id} className="px-4 py-3 space-y-2.5" style={i > 0 ? { borderTop: '1px solid var(--m-line)' } : undefined}>
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-[13.5px] font-medium m-mono" style={{ color: 'var(--m-fg)' }}>
                              {p.id}
                            </div>
                            <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                              {p.local ? 'Local endpoint' : `${p.models.length} cached models`}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className="px-2 py-0.5 rounded-md m-mono text-[12px]"
                              style={{
                                border: '1px solid var(--m-line-strong)',
                                color: p.local ? 'var(--m-muted)' : p.hasKey ? 'var(--m-add)' : 'var(--m-wait)',
                              }}
                            >
                              {p.local ? 'Local' : p.hasKey ? 'Key saved' : 'No key'}
                            </span>
                            {!p.local && (
                              <button
                                onClick={() => {
                                  setEditingKeyFor(editing ? null : p.id);
                                  setKeyDraft('');
                                }}
                                className="h-7 px-2.5 rounded-lg text-[12px] cursor-pointer"
                                style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                              >
                                {editing ? 'Cancel' : p.hasKey ? 'Replace key' : 'Add key'}
                              </button>
                            )}
                            {!p.local && p.hasKey && (
                              <button
                                onClick={() => void onRemoveProviderKey(p.id)}
                                className="h-7 px-2.5 rounded-lg text-[12px] cursor-pointer"
                                style={{ background: 'var(--m-danger-soft)', color: 'var(--m-danger)' }}
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </div>

                        {editing && (
                          <div className="flex items-center gap-2">
                            <input
                              type="password"
                              autoFocus
                              value={keyDraft}
                              onChange={(e) => setKeyDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void saveKey(p.id);
                              }}
                              placeholder={`Paste API key for ${p.id} (write-only)`}
                              className="flex-1 h-8 px-2.5 rounded-lg m-mono text-[12px] outline-none"
                              style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                            />
                            <button
                              onClick={() => void saveKey(p.id)}
                              disabled={!keyDraft.trim()}
                              className="h-8 px-3 rounded-lg text-[12px] font-medium cursor-pointer disabled:opacity-40"
                              style={{ background: 'var(--m-accent)', color: 'var(--m-on-accent)' }}
                            >
                              Save key
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}

          {page === 'models' && (
            <>
              <div>
                <h1 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
                  Models
                </h1>
                <p className="text-[13px] mt-1" style={{ color: 'var(--m-muted)' }}>
                  Role assignments and per-role thinking effort saved to <span className="m-mono">config.json</span>.
                </p>
              </div>
              <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                <div className="px-4 py-2.5 text-[12px] font-medium" style={{ color: 'var(--m-muted)' }}>
                  Model roles
                </div>
                <ModelSelectRow
                  label="default_model"
                  desc="Primary conversation model"
                  value={String(config.default_model ?? '')}
                  placeholder="opencode-go/glm-5.3"
                  allowClear={false}
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['default_model'], v)}
                />
                <ModelSelectRow
                  label="advisor.model"
                  desc="Second model that reviews work"
                  value={String(advisorCfg.model ?? '')}
                  placeholder="opencode-go/glm-5.3"
                  allowClear
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['advisor', 'model'], v)}
                />
                <div className="px-4 py-3 flex items-center justify-between gap-4" style={{ borderTop: '1px solid var(--m-line)' }}>
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      advisor.every
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      When the advisor runs.
                    </div>
                  </div>
                  <select
                    value={String(advisorCfg.every ?? 'final')}
                    onChange={(e) => onUpdateConfig(['advisor', 'every'], e.target.value)}
                    className="h-8 px-2 rounded-lg m-mono text-[12px] outline-none"
                    style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                  >
                    <option value="final">final</option>
                    <option value="turn">turn</option>
                    <option value="tool_batch">tool_batch</option>
                  </select>
                </div>
                <ModelSelectRow
                  label="approval.model"
                  desc="Separate smart-mode reviewer"
                  value={String(approvalCfg.model ?? '')}
                  placeholder="command-code/deepseek/deepseek-v4.1-flash"
                  allowClear
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['approval', 'model'], v)}
                />
                <ModelSelectRow
                  label="review.model"
                  desc="Model used by /review"
                  value={String(reviewCfg.model ?? '')}
                  placeholder="opencode-go/glm-5.3"
                  allowClear
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['review', 'model'], v)}
                />
                <ModelSelectRow
                  label="models.smol"
                  desc="Fast lightweight model"
                  value={String(modelsCfg.smol ?? '')}
                  placeholder="Not set"
                  allowClear
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['models', 'smol'], v)}
                />
                <ModelSelectRow
                  label="vision.model"
                  desc="Describes images for text-only models"
                  value={String(visionCfg.model ?? '')}
                  placeholder="Not set"
                  allowClear
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['vision', 'model'], v)}
                />
              </div>

              <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                <div className="px-4 py-2.5 text-[12px] font-medium" style={{ color: 'var(--m-muted)' }}>
                  Thinking effort per role
                </div>
                {THINKING_ROLES.map((role) => (
                  <div key={role} className="px-4 py-2.5 flex items-center justify-between" style={{ borderTop: '1px solid var(--m-line)' }}>
                    <span className="m-mono text-[12.5px]" style={{ color: 'var(--m-fg)' }}>
                      thinking.{role}
                    </span>
                    <select
                      value={String(thinkingCfg[role] ?? 'default')}
                      onChange={(e) => onUpdateConfig(['thinking', role], e.target.value)}
                      className="h-7 px-2 rounded-lg m-mono text-[12px] outline-none"
                      style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                    >
                      {THINKING_LEVELS.map((lv) => (
                        <option key={lv} value={lv}>
                          {lv}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </>
          )}

          {page === 'permissions' && (
            <>
              <h1 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
                Permissions
              </h1>
              <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                <div className="px-4 py-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                        Mode
                      </div>
                      <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                        Saved to <span className="m-mono">%USERPROFILE%\.mora\config.json</span>.
                      </div>
                    </div>
                    <select
                      value={pendingBypass ? 'bypass' : permMode}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === 'bypass' && permMode !== 'bypass') {
                          setPendingBypass(true);
                        } else {
                          setPendingBypass(false);
                          onUpdateConfig(['permissions', 'mode'], val);
                        }
                      }}
                      className="h-8 px-2 rounded-lg m-mono text-[12px] outline-none"
                      style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                    >
                      <option value="default">default</option>
                      <option value="accept_edits">accept_edits</option>
                      <option value="plan">plan</option>
                      <option value="smart">smart</option>
                      <option value="bypass">bypass</option>
                    </select>
                  </div>

                  {pendingBypass && (
                    <div className="p-3 rounded-lg flex flex-wrap items-center justify-between gap-2" style={{ background: 'var(--m-danger-soft)', color: 'var(--m-danger)' }}>
                      <span className="text-[12.5px]">Enable bypass mode? All tools will run without asking.</span>
                      <div className="flex gap-2">
                        <button
                          onClick={() => setPendingBypass(false)}
                          className="h-7 px-2.5 rounded-lg text-[12px] cursor-pointer"
                          style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                        >
                          Cancel
                        </button>
                        <button
                          onClick={() => {
                            setPendingBypass(false);
                            onUpdateConfig(['permissions', 'mode'], 'bypass');
                          }}
                          className="h-7 px-2.5 rounded-lg text-[12px] font-medium cursor-pointer"
                          style={{ background: 'var(--m-danger)', color: '#111111' }}
                        >
                          Confirm bypass
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="px-4 py-3.5 flex items-center justify-between gap-4" style={{ borderTop: '1px solid var(--m-line)' }}>
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      Sandbox enabled
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      Confine shell tool execution where supported.
                    </div>
                  </div>
                  <button
                    onClick={() => onUpdateConfig(['sandbox', 'enabled'], !sandboxCfg.enabled)}
                    className={`m-switch ${sandboxCfg.enabled ? 'on' : ''}`}
                    aria-label="Toggle sandbox"
                  />
                </div>

                <div className="px-4 py-3.5 flex items-center justify-between gap-4" style={{ borderTop: '1px solid var(--m-line)' }}>
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      Sandbox network
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      Allow outbound network access inside the sandbox.
                    </div>
                  </div>
                  <button
                    onClick={() => onUpdateConfig(['sandbox', 'network'], !sandboxCfg.network)}
                    className={`m-switch ${sandboxCfg.network ? 'on' : ''}`}
                    aria-label="Toggle sandbox network"
                  />
                </div>

                <ConfigInputRow
                  label="limits.turns"
                  desc="Maximum model calls per prompt"
                  value={String(limitsCfg.turns ?? '200')}
                  onSave={(v) => onUpdateConfig(['limits', 'turns'], Number(v) || 200)}
                />
                <ConfigInputRow
                  label="limits.time"
                  desc="Time limit per run (e.g. 15m)"
                  value={String(limitsCfg.time ?? '')}
                  placeholder="15m"
                  onSave={(v) => onUpdateConfig(['limits', 'time'], v)}
                />
              </div>
            </>
          )}

          {page === 'memory' && (
            <>
              <div>
                <h1 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
                  Memory
                </h1>
                <p className="text-[13px] mt-1" style={{ color: 'var(--m-muted)' }}>
                  Reads and updates <span className="m-mono">memory.jsonl</span> directly (project &amp; global).
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--m-muted)' }}>
                  Add memory note
                </div>
                <div className="rounded-xl p-3 flex flex-col gap-2" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                  <textarea
                    rows={2}
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    placeholder="Write a persistent note for mora…"
                    className="w-full resize-none bg-transparent outline-none text-[13.5px]"
                    style={{ color: 'var(--m-fg)' }}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={newScope}
                      onChange={(e) => setNewScope(e.target.value as 'project' | 'global')}
                      className="h-7 px-2 rounded-lg text-[12px] outline-none"
                      style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                    >
                      <option value="project" disabled={!activeProjectPath}>
                        Project scope
                      </option>
                      <option value="global">Global scope</option>
                    </select>
                    <button
                      onClick={() => {
                        const trimmed = newNote.trim();
                        if (!trimmed) return;
                        onAddMemory(newScope, trimmed);
                        setNewNote('');
                      }}
                      className="h-7 px-3 rounded-lg text-[12px] font-medium cursor-pointer"
                      style={{ background: 'var(--m-accent)', color: 'var(--m-on-accent)' }}
                    >
                      Save note
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-medium" style={{ color: 'var(--m-muted)' }}>
                    Saved notes ({filteredMemories.length})
                  </span>
                  <div className="p-0.5 rounded-lg flex items-center" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                    {(['all', 'project', 'global'] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setMemFilter(f)}
                        className="h-6 px-2.5 rounded-md text-[12px] font-medium capitalize cursor-pointer"
                        style={{
                          background: memFilter === f ? 'var(--m-bg)' : 'transparent',
                          color: memFilter === f ? 'var(--m-fg)' : 'var(--m-muted)',
                        }}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                  {filteredMemories.length === 0 ? (
                    <div className="p-4 text-[13px]" style={{ color: 'var(--m-muted)' }}>
                      No notes saved yet.
                    </div>
                  ) : (
                    filteredMemories.map((n, i) => (
                      <div
                        key={`${n.scope}-${n.id}`}
                        className="px-4 py-3 flex items-start gap-3"
                        style={i > 0 ? { borderTop: '1px solid var(--m-line)' } : undefined}
                      >
                        <div className="flex-1 text-[13.5px]" style={{ color: 'var(--m-fg)' }}>
                          {n.content}
                        </div>
                        <span className="px-2 py-0.5 rounded-md m-mono text-[12px] shrink-0" style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-muted)' }}>
                          {n.scope}
                        </span>
                        <button
                          onClick={() => onDeleteMemory(n.scope, n.id)}
                          className="text-[12px] cursor-pointer shrink-0"
                          style={{ color: 'var(--m-danger)' }}
                        >
                          Delete
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--m-muted)' }}>
                  Learning settings
                </div>
                <div className="rounded-xl px-4 py-3.5 flex items-center justify-between gap-4" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      memory.reflect
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      Auto writes project notes in trusted repos only.
                    </div>
                  </div>
                  <div className="p-0.5 rounded-lg flex items-center" style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line)' }}>
                    {['off', 'suggest', 'auto'].map((v) => (
                      <button
                        key={v}
                        onClick={() => onUpdateConfig(['memory', 'reflect'], v)}
                        className="h-6 px-2.5 rounded-md text-[12px] font-medium capitalize cursor-pointer"
                        style={{
                          background: reflectMode === v ? 'var(--m-sel)' : 'transparent',
                          color: reflectMode === v ? 'var(--m-fg)' : 'var(--m-muted)',
                        }}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}

          {page === 'orchestrator' && (
            <>
              <h1 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
                Orchestrator
              </h1>
              <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      Enabled
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      Planner/executor split (takes effect on next session).
                    </div>
                  </div>
                  <button
                    onClick={() => onUpdateConfig(['orchestrator', 'enabled'], !orchCfg.enabled)}
                    className={`m-switch ${orchCfg.enabled ? 'on' : ''}`}
                    aria-label="Toggle orchestrator"
                  />
                </div>
                <ModelSelectRow
                  label="orchestrator.planner"
                  desc="Model used for planning & review"
                  value={String(orchCfg.planner ?? '')}
                  placeholder="opencode-go/glm-5.3"
                  allowClear
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['orchestrator', 'planner'], v)}
                />
                <ModelSelectRow
                  label="orchestrator.executor"
                  desc="Model used for edits, builds & tests"
                  value={String(orchCfg.executor ?? '')}
                  placeholder="command-code/deepseek/deepseek-v4.1-flash"
                  allowClear
                  providers={providers}
                  onFetchProviderModels={onFetchProviderModels}
                  onSelect={(v) => onUpdateConfig(['orchestrator', 'executor'], v)}
                />
                <div className="px-4 py-3.5 flex items-center justify-between gap-4" style={{ borderTop: '1px solid var(--m-line)' }}>
                  <div>
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      orchestrator.review
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      Allow periodic progress reviews by planner.
                    </div>
                  </div>
                  <button
                    onClick={() => onUpdateConfig(['orchestrator', 'review'], orchCfg.review === false)}
                    className={`m-switch ${orchCfg.review !== false ? 'on' : ''}`}
                    aria-label="Toggle orchestrator review"
                  />
                </div>
                <ConfigInputRow
                  label="orchestrator.check_every"
                  desc="Executor steps between planner reviews"
                  value={String(orchCfg.check_every ?? '15')}
                  onSave={(v) => onUpdateConfig(['orchestrator', 'check_every'], Number(v) || 15)}
                />
                <ConfigInputRow
                  label="orchestrator.max_reviews"
                  desc="Maximum planner reviews per run"
                  value={String(orchCfg.max_reviews ?? '2')}
                  onSave={(v) => onUpdateConfig(['orchestrator', 'max_reviews'], Number(v) || 2)}
                />
              </div>
            </>
          )}

          {page === 'mcp' && (
            <>
              <div>
                <h1 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
                  MCP &amp; Skills
                </h1>
                <p className="text-[13px] mt-1" style={{ color: 'var(--m-muted)' }}>
                  Repo-supplied <span className="m-mono">.mcp.json</span> and hooks only run for trusted projects.
                </p>
              </div>

              <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                      Project trust
                    </div>
                    <div className="text-[12px] m-mono truncate" style={{ color: 'var(--m-muted)' }}>
                      {resources.project_root || 'No project selected'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span
                      className="px-2 py-0.5 rounded-md m-mono text-[12px]"
                      style={{
                        border: '1px solid var(--m-line-strong)',
                        color: resources.trust_state === 'trusted' ? 'var(--m-add)' : 'var(--m-wait)',
                      }}
                    >
                      {resources.trust_state}
                    </span>
                    <button
                      onClick={() => void onSetProjectTrust(resources.trust_state !== 'trusted')}
                      disabled={!activeProjectPath}
                      className={`m-switch ${resources.trust_state === 'trusted' ? 'on' : ''}`}
                      aria-label="Toggle project trust"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--m-muted)' }}>
                  MCP servers ({resources.mcp_servers.length})
                </div>
                <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                  {resources.mcp_servers.length === 0 ? (
                    <div className="p-4 text-[13px]" style={{ color: 'var(--m-muted)' }}>
                      No MCP servers discovered.
                    </div>
                  ) : (
                    resources.mcp_servers.map((s, i) => (
                      <div key={`${s.source}-${s.name}`} className="px-4 py-2.5 flex items-center justify-between" style={i > 0 ? { borderTop: '1px solid var(--m-line)' } : undefined}>
                        <span className="m-mono text-[12.5px]" style={{ color: 'var(--m-fg)' }}>
                          {s.name}
                        </span>
                        <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                          {s.source}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--m-muted)' }}>
                  Skills ({resources.skills.length})
                </div>
                <div className="rounded-xl overflow-hidden" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                  {resources.skills.length === 0 ? (
                    <div className="p-4 text-[13px]" style={{ color: 'var(--m-muted)' }}>
                      No skills discovered.
                    </div>
                  ) : (
                    resources.skills.map((s, i) => (
                      <div key={`${s.source}-${s.name}`} className="px-4 py-2.5 flex items-center justify-between" style={i > 0 ? { borderTop: '1px solid var(--m-line)' } : undefined}>
                        <span className="m-mono text-[12.5px]" style={{ color: 'var(--m-fg)' }}>
                          {s.name}
                        </span>
                        <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                          {s.source}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
