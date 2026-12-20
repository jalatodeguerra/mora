import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  ApprovalRequest,
  ArtifactMeta,
  AskUserRequest,
  PlanItem,
  ToolCallItem,
  TranscriptBlock,
} from '../types';

interface Props {
  blocks: TranscriptBlock[];
  plan: PlanItem[];
  running: boolean;
  onReplyApproval: (req: ApprovalRequest, optionId: string) => void;
  onReplyQuestion: (req: AskUserRequest, answer: string | string[] | null) => void;
  onOpenArtifact: (artifact: ArtifactMeta) => void;
  onOpenSubagentByToolId: (toolCallId: string) => void;
}

function ToolIcon({ verb, running }: { verb: string; running: boolean }) {
  if (running) {
    return (
      <span
        className="w-3 h-3 rounded-full border-[1.5px] m-spin shrink-0"
        style={{ borderColor: 'var(--m-work)', borderTopColor: 'transparent' }}
      />
    );
  }
  const low = verb.toLowerCase();
  if (low.includes('read') || low.includes('edit') || low.includes('write') || low.includes('hashline')) {
    return (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" style={{ color: 'var(--m-muted)' }}>
        <path d="M5.5 4.5L2.5 8l3 3.5M10.5 4.5l3 3.5-3 3.5M9 3l-2 10" />
      </svg>
    );
  }
  if (low.includes('bash') || low.includes('exec') || low.includes('python')) {
    return (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" style={{ color: 'var(--m-muted)' }}>
        <path d="M3 4.5L6.5 8 3 11.5M8 11.5h5" />
      </svg>
    );
  }
  if (low.includes('task') || low.includes('spawn')) {
    return (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" style={{ color: 'var(--m-muted)' }}>
        <circle cx="5.5" cy="5.5" r="2.1" />
        <circle cx="11" cy="6.5" r="1.7" />
        <path d="M2 13c.5-2 2-3.2 3.5-3.2s3 1.2 3.5 3.2" />
      </svg>
    );
  }
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" style={{ color: 'var(--m-muted)' }}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.5 10.5L13.5 13.5" />
    </svg>
  );
}

function fmtDur(ms?: number): string {
  if (ms === undefined) return '';
  return `${(ms / 1000).toFixed(1)}s`;
}

function ToolGroupView({
  calls,
  running,
  onOpenSubagentByToolId,
}: {
  calls: ToolCallItem[];
  running: boolean;
  onOpenSubagentByToolId: (toolCallId: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const failedCount = calls.filter((c) => c.status === 'failed').length;
  const totalMs = calls.reduce((s, c) => s + (c.durationMs ?? 0), 0);

  return (
    <div className="space-y-0.5">
      <button
        onClick={() => setOpen((v) => !v)}
        className="h-7 px-2 -ml-2 rounded-lg inline-flex items-center gap-1.5 text-[13px] cursor-pointer hover:bg-white/5"
      >
        {running && (
          <span
            className="w-3 h-3 rounded-full border-[1.6px] m-spin shrink-0"
            style={{ borderColor: 'var(--m-work)', borderTopColor: 'transparent' }}
          />
        )}
        <span style={{ color: 'var(--m-muted)' }}>
          {running
            ? `Running ${calls.length} ${calls.length === 1 ? 'tool' : 'tools'}`
            : `Ran ${calls.length} ${calls.length === 1 ? 'tool' : 'tools'}`}
        </span>
        {failedCount > 0 && <span style={{ color: 'var(--m-danger)' }}>· {failedCount} failed</span>}
        {totalMs > 0 && (
          <span className="m-mono text-[12px]" style={{ color: 'var(--m-faint)' }}>
            {fmtDur(totalMs)}
            {running ? ' so far' : ''}
          </span>
        )}
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          style={{
            color: 'var(--m-muted)',
            transform: `rotate(${open ? '0deg' : '-90deg'})`,
            transition: 'transform 120ms',
          }}
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>

      {open && (
        <div className="pl-4 space-y-0.5">
          {calls.map((c) => {
            const isExp = !!expanded[c.id];
            const isRun = c.status === 'pending' || c.status === 'in_progress';
            const isTask = c.verb.toLowerCase() === 'task';
            const canExp = !!(c.output || c.diff);
            return (
              <div key={c.id}>
                <div
                  onClick={() => {
                    if (isTask) {
                      onOpenSubagentByToolId(c.id);
                    } else if (canExp) {
                      setExpanded((prev) => ({ ...prev, [c.id]: !prev[c.id] }));
                    }
                  }}
                  className={`min-h-[28px] px-2 -ml-2 py-0.5 rounded-lg flex items-center gap-2 text-[13px] ${
                    canExp || isTask ? 'cursor-pointer hover:bg-white/5' : ''
                  }`}
                >
                  <span className="shrink-0" style={{ color: 'var(--m-muted)' }}>
                    {c.verb}
                  </span>
                  <ToolIcon verb={c.verb} running={isRun} />
                  <span
                    className="m-mono text-[12.5px] truncate"
                    style={{ color: isTask ? 'var(--m-accent)' : 'var(--m-fg)' }}
                  >
                    {c.arg || c.title}
                  </span>
                  {c.durationMs !== undefined && (
                    <span className="m-mono text-[12px] shrink-0" style={{ color: 'var(--m-faint)' }}>
                      {fmtDur(c.durationMs)}
                    </span>
                  )}
                  {typeof c.add === 'number' && (
                    <span className="m-mono text-[12px] shrink-0" style={{ color: 'var(--m-add)' }}>
                      +{c.add}
                    </span>
                  )}
                  {typeof c.del === 'number' && (
                    <span className="m-mono text-[12px] shrink-0" style={{ color: 'var(--m-del)' }}>
                      −{c.del}
                    </span>
                  )}
                  {c.status === 'failed' && (
                    <span className="text-[12px] font-medium shrink-0" style={{ color: 'var(--m-danger)' }}>
                      Failed
                    </span>
                  )}
                  {canExp && !isTask && (
                    <span className="text-[12px] m-mono shrink-0" style={{ color: 'var(--m-faint)' }}>
                      {isExp ? '▾' : '▸'}
                    </span>
                  )}
                </div>

                {isExp && c.diff && (
                  <div
                    className="ml-2 my-1.5 rounded-lg overflow-hidden m-mono text-[12px]"
                    style={{ border: '1px solid var(--m-line)', background: 'var(--m-raised)' }}
                  >
                    <div className="px-3 py-1" style={{ color: 'var(--m-muted)', borderBottom: '1px solid var(--m-line)' }}>
                      {c.diff.path}
                    </div>
                    <div className="py-1 max-h-60 overflow-auto m-scroll">
                      {c.diff.oldText.split('\n').map((line, i) => (
                        <div key={`o${i}`} className="px-3 py-0.5 whitespace-pre-wrap" style={{ background: 'var(--m-del-bg)', color: 'var(--m-del)' }}>
                          − {line}
                        </div>
                      ))}
                      {c.diff.newText.split('\n').map((line, i) => (
                        <div key={`n${i}`} className="px-3 py-0.5 whitespace-pre-wrap" style={{ background: 'var(--m-add-bg)', color: 'var(--m-add)' }}>
                          + {line}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {isExp && !c.diff && c.output && (
                  <pre
                    className="ml-2 my-1.5 px-3 py-2 rounded-lg m-mono text-[12px] max-h-56 overflow-auto m-scroll whitespace-pre-wrap"
                    style={{
                      background: c.status === 'failed' ? 'var(--m-danger-soft)' : 'var(--m-raised)',
                      color: c.status === 'failed' ? 'var(--m-danger)' : 'var(--m-fg)',
                      border: '1px solid var(--m-line)',
                    }}
                  >
                    {c.output}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function QuestionCard({
  req,
  resolved,
  onReply,
}: {
  req: AskUserRequest;
  resolved?: string;
  onReply: (answer: string | string[] | null) => void;
}) {
  const [pickedMulti, setPickedMulti] = useState<string[]>([]);
  const [other, setOther] = useState('');

  const toggleMulti = (label: string) =>
    setPickedMulti((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label]));

  return (
    <div
      className="rounded-xl p-4 space-y-3 m-shadow"
      style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
    >
      <div className="text-[12px] uppercase tracking-wider font-medium" style={{ color: 'var(--m-accent)' }}>
        {req.header || 'Question from mora'}
      </div>
      <div className="text-[14.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
        {req.question}
      </div>

      {resolved ? (
        <div className="text-[12.5px] m-mono" style={{ color: 'var(--m-muted)' }}>
          Answer: {resolved}
        </div>
      ) : req.kind === 'text' ? (
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && other.trim()) onReply(other.trim());
            }}
            placeholder="Type your answer…"
            className="flex-1 h-8 px-2.5 rounded-lg text-[13px] outline-none"
            style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
          />
          <button
            onClick={() => other.trim() && onReply(other.trim())}
            className="h-8 px-3 rounded-lg text-[12.5px] font-medium cursor-pointer"
            style={{ background: 'var(--m-accent)', color: 'var(--m-on-accent)' }}
          >
            Submit
          </button>
          <button
            onClick={() => onReply(null)}
            className="h-8 px-3 rounded-lg text-[12.5px] cursor-pointer"
            style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-muted)' }}
          >
            Dismiss
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="space-y-1.5">
            {req.options.map((opt) => {
              const checked = pickedMulti.includes(opt.label);
              if (req.kind === 'multi') {
                return (
                  <label
                    key={opt.label}
                    className="w-full px-3 py-2 rounded-lg flex items-start gap-2.5 cursor-pointer hover:bg-white/5"
                    style={{ border: '1px solid var(--m-line)', background: checked ? 'var(--m-sel)' : 'transparent' }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleMulti(opt.label)}
                      className="mt-1 accent-[var(--m-accent)]"
                    />
                    <div>
                      <div className="text-[13px] font-medium" style={{ color: 'var(--m-fg)' }}>
                        {opt.label}
                      </div>
                      {opt.description && (
                        <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                          {opt.description}
                        </div>
                      )}
                    </div>
                  </label>
                );
              }
              return (
                <button
                  key={opt.label}
                  onClick={() => onReply(opt.label)}
                  className="w-full text-left px-3 py-2 rounded-lg cursor-pointer hover:bg-white/5"
                  style={{ border: '1px solid var(--m-line-strong)' }}
                >
                  <div className="text-[13px] font-medium" style={{ color: 'var(--m-fg)' }}>
                    {opt.label}
                  </div>
                  {opt.description && (
                    <div className="text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      {opt.description}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {req.allowOther && (
            <input
              type="text"
              value={other}
              onChange={(e) => setOther(e.target.value)}
              placeholder="Other…"
              className="w-full h-8 px-2.5 rounded-lg text-[13px] outline-none"
              style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
            />
          )}

          <div className="flex flex-wrap gap-2">
            {(req.kind === 'multi' || req.allowOther) && (
              <button
                onClick={() => {
                  if (req.kind === 'multi') {
                    const out = [...pickedMulti];
                    if (other.trim()) out.push(other.trim());
                    onReply(out);
                  } else if (other.trim()) {
                    onReply(other.trim());
                  }
                }}
                className="h-8 px-3 rounded-lg text-[12.5px] font-medium cursor-pointer"
                style={{ background: 'var(--m-accent)', color: 'var(--m-on-accent)' }}
              >
                Submit
              </button>
            )}
            <button
              onClick={() => onReply(null)}
              className="h-8 px-3 rounded-lg text-[12.5px] cursor-pointer"
              style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-muted)' }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function TaskCard({ plan }: { plan: PlanItem[] }) {
  const [expanded, setExpanded] = useState(true);
  if (!plan.length) return null;
  const doneCount = plan.filter((p) => p.status === 'completed').length;
  const activeItem = plan.find((p) => p.status === 'in_progress') ?? plan.find((p) => p.status === 'pending');

  return (
    <div
      id="mora-task-card"
      className="rounded-[12px] overflow-hidden"
      style={{ border: '1px solid var(--m-line)', background: 'var(--m-raised)' }}
    >
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between cursor-pointer hover:bg-white/5"
      >
        <span className="text-[12.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
          Tasks
        </span>
        <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
          {doneCount} / {plan.length} done
        </span>
      </button>

      {expanded && (
        <div className="px-3.5 pb-2.5 space-y-1.5 pt-2.5" style={{ borderTop: '1px solid var(--m-line)' }}>
          {plan.map((t, idx) => (
            <div key={idx} className="flex items-center gap-2.5 text-[13px]">
              {t.status === 'completed' ? (
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="var(--m-add)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                  <circle cx="8" cy="8" r="6" />
                  <path d="M5.5 8.2l1.7 1.7 3.3-3.5" />
                </svg>
              ) : t.status === 'in_progress' ? (
                <span className="m-dot-pulse inline-flex items-center justify-center gap-0.5 w-[15px] shrink-0">
                  <span />
                  <span />
                  <span />
                </span>
              ) : (
                <span className="w-[15px] h-[15px] rounded-full shrink-0" style={{ border: '1.5px solid var(--m-faint)' }} />
              )}
              <span
                style={{
                  color: t.status === 'completed' ? 'var(--m-muted)' : 'var(--m-fg)',
                  textDecoration: t.status === 'completed' ? 'line-through' : 'none',
                }}
              >
                {t.content}
              </span>
            </div>
          ))}
        </div>
      )}

      {activeItem && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="w-full px-3.5 py-2 flex items-center gap-1.5 text-[12.5px] cursor-pointer hover:bg-white/5"
          style={{ borderTop: '1px solid var(--m-line)' }}
        >
          <span className="m-shimmer font-medium">{activeItem.content}</span>
          <span style={{ color: 'var(--m-muted)' }}>›</span>
        </button>
      )}
    </div>
  );
}

export function Transcript({
  blocks,
  plan,
  running,
  onReplyApproval,
  onReplyQuestion,
  onOpenArtifact,
  onOpenSubagentByToolId,
}: Props) {
  if (blocks.length === 0 && plan.length === 0) {
    return (
      <div className="max-w-[780px] mx-auto pt-24 pb-8 text-center space-y-2">
        <div className="inline-flex items-center justify-center w-10 h-10 rounded-full mb-1" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
          <span className="w-3.5 h-3.5 rounded-full" style={{ background: 'var(--m-berry)' }} />
        </div>
        <h2 className="text-[18px] font-semibold tracking-tight" style={{ color: 'var(--m-fg)' }}>
          mora
        </h2>
        <p className="text-[13.5px]" style={{ color: 'var(--m-muted)' }}>
          Start a prompt below. mora runs directly over <span className="m-mono text-[12.5px]">mora acp</span>.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-[780px] mx-auto space-y-5">
      {blocks.map((b) => {
        if (b.type === 'user') {
          return (
            <div key={b.id} className="flex flex-col items-end gap-1">
              {b.attachments && b.attachments.length > 0 && (
                <div className="flex flex-wrap justify-end gap-1">
                  {b.attachments.map((a, idx) => (
                    <span
                      key={idx}
                      className="px-2 py-0.5 rounded-md m-mono text-[12px]"
                      style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)', color: 'var(--m-muted)' }}
                    >
                      {a.name}
                    </span>
                  ))}
                </div>
              )}
              {b.text && (
                <div
                  className="max-w-[80%] px-3.5 py-2.5 rounded-[14px] text-[14.5px] leading-[1.55] whitespace-pre-wrap"
                  style={{ background: 'var(--m-bubble)', color: 'var(--m-fg)' }}
                >
                  {b.text}
                </div>
              )}
            </div>
          );
        }

        if (b.type === 'assistant') {
          return (
            <div key={b.id} className="space-y-2">
              {b.thinking && (
                <details className="text-[12.5px]" style={{ color: 'var(--m-muted)' }}>
                  <summary className="cursor-pointer select-none hover:text-white/80">Thinking</summary>
                  <div className="mt-1.5 pl-3 whitespace-pre-wrap text-[12.5px]" style={{ borderLeft: '1px solid var(--m-line-strong)', color: 'var(--m-muted)' }}>
                    {b.thinking}
                  </div>
                </details>
              )}
              {b.text && (
                <div className="m-prose text-[14.5px] leading-[1.6]" style={{ color: 'var(--m-fg)' }}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{b.text}</ReactMarkdown>
                </div>
              )}
            </div>
          );
        }

        if (b.type === 'tool_group') {
          return (
            <ToolGroupView
              key={b.id}
              calls={b.calls}
              running={b.running}
              onOpenSubagentByToolId={onOpenSubagentByToolId}
            />
          );
        }

        if (b.type === 'approval') {
          return (
            <div
              key={b.id}
              className="rounded-xl p-4 space-y-3 m-shadow"
              style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
            >
              <div className="text-[12px] uppercase tracking-wider font-medium" style={{ color: 'var(--m-wait)' }}>
                Approval needed
              </div>
              <div className="text-[14.5px] font-semibold" style={{ color: 'var(--m-fg)' }}>
                {b.req.title}
              </div>
              {b.req.rawInput !== undefined && (
                <pre
                  className="p-2.5 rounded-lg m-mono text-[12px] overflow-x-auto max-h-40 m-scroll"
                  style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)', color: 'var(--m-fg)' }}
                >
                  {typeof b.req.rawInput === 'string'
                    ? b.req.rawInput
                    : JSON.stringify(b.req.rawInput, null, 2)}
                </pre>
              )}
              {b.resolved ? (
                <div className="text-[12.5px] m-mono" style={{ color: 'var(--m-muted)' }}>
                  Decision: {b.resolved}
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {b.req.options.map((opt, idx) => {
                    const isReject = opt.kind.includes('reject');
                    const isPrimary = idx === 0 && !isReject;
                    return (
                      <button
                        key={opt.optionId}
                        onClick={() => onReplyApproval(b.req, opt.optionId)}
                        className="h-8 px-3 rounded-lg text-[12.5px] font-medium cursor-pointer"
                        style={
                          isPrimary
                            ? { background: 'var(--m-accent)', color: 'var(--m-on-accent)' }
                            : isReject
                            ? { background: 'var(--m-danger-soft)', color: 'var(--m-danger)' }
                            : { border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }
                        }
                      >
                        {opt.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }

        if (b.type === 'question') {
          return (
            <QuestionCard
              key={b.id}
              req={b.req}
              resolved={b.resolved}
              onReply={(ans) => onReplyQuestion(b.req, ans)}
            />
          );
        }

        if (b.type === 'artifact') {
          const latest = b.artifact.versions[b.artifact.versions.length - 1]?.n ?? 1;
          return (
            <button
              key={b.id}
              onClick={() => onOpenArtifact(b.artifact)}
              className="w-full text-left rounded-[12px] p-3 flex items-center gap-3 cursor-pointer hover:brightness-110"
              style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}
            >
              <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-accent)' }}>
                <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2.5" y="2" width="11" height="12" rx="1.8" />
                  <line x1="5" y1="6" x2="11" y2="6" />
                  <line x1="5" y1="9" x2="9" y2="9" />
                </svg>
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium truncate" style={{ color: 'var(--m-fg)' }}>
                  {b.artifact.title}
                </div>
                <div className="text-[12px] m-mono mt-0.5" style={{ color: 'var(--m-muted)' }}>
                  v{latest} · {b.artifact.kind}
                  {b.artifact.folder ? ` · ${b.artifact.folder}` : ''}
                </div>
              </div>
              <span
                className="px-2.5 py-1 rounded-lg text-[12px] font-medium shrink-0"
                style={{ background: 'var(--m-sel)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
              >
                Open
              </span>
            </button>
          );
        }

        return null;
      })}

      <TaskCard plan={plan} />

      {running && (
        <div className="flex items-center gap-2 text-[12.5px]" style={{ color: 'var(--m-muted)' }}>
          <span
            className="w-3 h-3 rounded-full border-[1.6px] m-spin"
            style={{ borderColor: 'var(--m-work)', borderTopColor: 'transparent' }}
          />
          <span className="m-shimmer">Working…</span>
        </div>
      )}
    </div>
  );
}
