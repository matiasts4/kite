import React, { useMemo, useState } from 'react';
import {
  AlertCircle, Bell, Check, ChevronRight, Copy,
  GitBranch, LayoutGrid, Pencil, Pin, Terminal,
} from 'lucide-react';
import '../views/chat/styles/chat-core.css';
import '../views/chat/composer/composer.css';
import { ChatItemRow } from '../views/chat/ChatItemRow';
import { GitBranchMenu } from '../views/chat/GitBranchMenu';
import { TaskListTimelineRow } from '../views/chat/taskList/TaskListTimelineRow';
import { BackgroundTasksPill } from '../views/chat/BackgroundTasksPill';
import { ChatApprovalCard, type ApprovalDecision } from '../views/chat/ChatApprovalCard';
import { ComposerPendingUserInputPanel } from '../views/chat/ComposerPendingUserInputPanel';
import { ChatPlanPanel, type PlanStatus } from '../views/chat/ChatPlanPanel';
import { ChatErrorCard } from '../views/chat/ChatErrorCard';
import { ThreadErrorBanner } from '../views/chat/ThreadErrorBanner';
import { QueuedRunsControl } from '../views/chat/QueuedRunsControl';
import {
  buildLabBackgroundTasks, buildLabPlan, buildLabTaskList,
  LAB_APPROVALS, LAB_ASSISTANT_ITEM, LAB_BRANCHES, LAB_ERRORS,
  LAB_QUESTIONS, LAB_QUEUED_RUNS, LAB_USER_ITEM,
} from './threadCraftLabFixtures';
import '../views/chat/styles/chat-markdown-actions.css';
import '../views/chat/styles/chat-thread-hud.css';
import '../argosFloat.css';
import '../status-bar/status-bar.css';
import './thread-craft-lab.css';

const LAB_SECTIONS = [
  { id: 'lab-hover', num: '01', shortLabel: 'Hover Actions' },
  { id: 'lab-branches', num: '02', shortLabel: 'Git Branches' },
  { id: 'lab-tasks', num: '03', shortLabel: 'Thread Tasks' },
  { id: 'lab-bgtasks', num: '04', shortLabel: 'Background Pill' },
  { id: 'lab-approval', num: '05', shortLabel: 'Approvals' },
  { id: 'lab-questions', num: '06', shortLabel: 'Agent Questions' },
  { id: 'lab-plan', num: '07', shortLabel: 'Proposed Plan' },
  { id: 'lab-errors', num: '08', shortLabel: 'Network Errors' },
  { id: 'lab-header', num: '09', shortLabel: 'Clean Header' },
  { id: 'lab-mini', num: '10', shortLabel: 'Mini Actions' },
  { id: 'lab-argos', num: '11', shortLabel: 'Argos Pill' },
] as const;

interface CompareSectionProps {
  id: string;
  num: string;
  title: string;
  description: string;
  controls?: React.ReactNode;
  beforeNote: string;
  before: React.ReactNode;
  afterTitle: string;
  afterNote: string;
  after: React.ReactNode;
  afterStageClassName?: string;
}

const CompareSection: React.FC<CompareSectionProps> = ({
  id, num, title, description, controls,
  beforeNote, before, afterTitle, afterNote, after, afterStageClassName,
}) => (
  <section id={id} className="craft-lab__section">
    <div className="craft-lab__section-head">
      <div className="craft-lab__section-title-row">
        <span className="craft-lab__index">{num}</span>
        <div>
          <h2 className="craft-lab__section-title">{title}</h2>
          <p className="craft-lab__section-desc">{description}</p>
        </div>
      </div>
      {controls}
    </div>
    <div className="craft-lab__compare">
      <div className="craft-lab__pane">
        <div className="craft-lab__pane-bar">
          <span className="craft-lab__badge-before">Before</span>
          <span className="craft-lab__pane-note">{beforeNote}</span>
        </div>
        <div className="craft-lab__stage">{before}</div>
      </div>
      <div className="craft-lab__pane craft-lab__pane--after">
        <div className="craft-lab__pane-bar">
          <span className="craft-lab__badge-after">{afterTitle}</span>
          <span className="craft-lab__pane-note">{afterNote}</span>
        </div>
        <div className={`craft-lab__stage${afterStageClassName ? ` ${afterStageClassName}` : ''}`}>
          {after}
        </div>
      </div>
    </div>
  </section>
);

export const ThreadCraftLab: React.FC = () => {
  const [forceHover, setForceHover] = useState(true);
  const [hoverReceipt, setHoverReceipt] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>(LAB_BRANCHES);
  const [currentBranch, setCurrentBranch] = useState('feat/blood-browser');
  const [taskMode, setTaskMode] = useState<'active' | 'done' | 'failed'>('active');
  const [bgMode, setBgMode] = useState<'single' | 'multi'>('single');
  const [approvalScenario, setApprovalScenario] = useState<'command' | 'sensitive' | 'diff'>('command');
  const [approvalVariant, setApprovalVariant] = useState<'inline' | 'docked'>('inline');
  const [approvalReceipt, setApprovalReceipt] = useState<string | null>(null);
  const [questionKey, setQuestionKey] = useState(0);
  const [questionReceipt, setQuestionReceipt] = useState<string | null>(null);
  const [planStatus, setPlanStatus] = useState<PlanStatus>('ready');
  const [planReceipt, setPlanReceipt] = useState<string | null>(null);
  const [errorScenario, setErrorScenario] = useState<'timeout' | 'unavailable' | 'stream' | 'quota'>('timeout');
  const [errorReceipt, setErrorReceipt] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const [queuedRuns, setQueuedRuns] = useState(LAB_QUEUED_RUNS);
  const [argosActive, setArgosActive] = useState(false);

  const labTasks = useMemo(() => buildLabTaskList(taskMode), [taskMode]);
  const bgTasks = useMemo(() => buildLabBackgroundTasks(bgMode), [bgMode]);
  const labPlan = useMemo(() => buildLabPlan(planStatus), [planStatus]);

  const handleDecision = (decision: ApprovalDecision, requestId: string) => {
    setApprovalReceipt(`Decision: ${decision} (${requestId}) — sidebar clears Needs you immediately`);
  };

  const handleCreateBranch = (name: string) => {
    setBranches((prev) => (prev.includes(name) ? prev : [name, ...prev]));
    setCurrentBranch(name);
  };

  return (
    <div className="craft-lab" data-testid="thread-craft-lab">
      <nav className="craft-lab__nav scroll-quiet" aria-label="Jump to Craft Lab sections">
        {LAB_SECTIONS.map((sec) => (
          <a key={sec.id} href={`#${sec.id}`} className="craft-lab__nav-pill">
            <span className="craft-lab__nav-num">{sec.num}</span>
            <span>{sec.shortLabel}</span>
          </a>
        ))}
      </nav>

      <CompareSection
        id="lab-hover"
        num="01"
        title="Prompt & Message Hover Actions"
        description="Replaces the bulky 240px frosted slab with a razor-compact 26px icon-first rail."
        controls={
          <div className="craft-lab__seg">
            <button type="button" className={`craft-lab__seg-btn${forceHover ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setForceHover(true)}>Always visible</button>
            <button type="button" className={`craft-lab__seg-btn${!forceHover ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setForceHover(false)}>Reveal on hover</button>
          </div>
        }
        beforeNote="Oversized slab + verbose text labels"
        before={
          <div className="legacy-hover-box">
            <div className="legacy-hover-bubble">{LAB_USER_ITEM.text}</div>
            <div className="legacy-hover-bar">
              <span className="legacy-hover-btn"><Copy size={12} /> Copy</span>
              <span className="legacy-hover-btn"><Pin size={12} /> Pin</span>
              <span className="legacy-hover-btn"><Pencil size={12} /> Edit from here</span>
            </div>
          </div>
        }
        afterTitle="After — Live ChatItemRow"
        afterNote="~84px icon rail · tooltips + rewind menu"
        afterStageClassName={forceHover ? 'craft-lab__force-hover' : undefined}
        after={
          <>
            <div className="craft-lab__hover-pad">
              <ChatItemRow
                item={LAB_USER_ITEM}
                threadId="lab-thread"
                onEditUserMessage={(text) => setHoverReceipt(`Edit prompt triggered (${text.slice(0, 36)}…)`)}
                onRewindTranscript={() => setHoverReceipt('Rewind transcript invoked')}
              />
            </div>
            <ChatItemRow item={LAB_ASSISTANT_ITEM} threadId="lab-thread" />
            {hoverReceipt ? <div className="craft-lab__receipt">{hoverReceipt}</div> : null}
          </>
        }
      />

      <CompareSection
        id="lab-branches"
        num="02"
        title="Unified Git Branch Selector"
        description="Command-palette branch menu shared by header and composer: anchored fixed portal, flush integrated search, bounded scroll, and + New flow."
        controls={<span className="craft-lab__receipt">Current: {currentBranch} ({branches.length} branches)</span>}
        beforeNote="Duplicated unbounded composer dropdown without + New"
        before={
          <div className="legacy-branch-list">
            {LAB_BRANCHES.slice(0, 9).map((b) => (
              <div key={b} className={`legacy-branch-item${b === currentBranch ? ' legacy-branch-item--active' : ''}`}>
                <GitBranch size={12} />
                <span>{b}</span>
              </div>
            ))}
          </div>
        }
        afterTitle="After — Live GitBranchMenu (Header + Composer)"
        afterNote="Anchored portals + live open inspector"
        after={
          <div className="craft-lab__branch-stack">
            <div className="craft-lab__branch-row">
              <div>
                <div className="craft-lab__pane-note craft-lab__branch-label">Header trigger (opens down)</div>
                <GitBranchMenu
                  currentBranch={currentBranch}
                  branches={branches}
                  placement="bottom"
                  triggerVariant="header"
                  onSelectBranch={setCurrentBranch}
                  onCreateBranch={handleCreateBranch}
                />
              </div>
              <div>
                <div className="craft-lab__pane-note craft-lab__branch-label">Composer trigger (opens up)</div>
                <GitBranchMenu
                  currentBranch={currentBranch}
                  branches={branches}
                  placement="top"
                  triggerVariant="composer"
                  onSelectBranch={setCurrentBranch}
                  onCreateBranch={handleCreateBranch}
                />
              </div>
            </div>
            <div className="craft-lab__branch-inline-preview">
              <GitBranchMenu
                currentBranch={currentBranch}
                branches={branches}
                placement="bottom"
                triggerVariant="header"
                portal={false}
                autoFocus={false}
                open={true}
                onSelectBranch={setCurrentBranch}
                onCreateBranch={handleCreateBranch}
              />
            </div>
          </div>
        }
      />

      <CompareSection
        id="lab-tasks"
        num="03"
        title="Thread Tasks & Execution Timeline"
        description="Live SVG progress dial, segmented step meter, connected vertical timeline spine, and elevated active-step spotlight plate."
        controls={
          <div className="craft-lab__seg">
            {(['active', 'done', 'failed'] as const).map((m) => (
              <button key={m} type="button" className={`craft-lab__seg-btn${taskMode === m ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setTaskMode(m)}>
                {m === 'active' ? 'In progress (2/6)' : m === 'done' ? 'All done (6/6)' : 'Failed (2/4)'}
              </button>
            ))}
          </div>
        }
        beforeNote="Cramped 28px bar + tiny 11px unnumbered list"
        before={
          <div>
            <div className="legacy-task-row">
              <span className="craft-lab__grow">Upgrading approval gate and decision prompt</span>
              <span>2/6</span>
              <span>Full task list</span>
              <ChevronRight size={12} />
            </div>
            <ul className="legacy-task-list">
              <li>✓ Audit existing chat components &amp; CSS tokens</li>
              <li>✓ Extract unified GitBranchMenu component</li>
              <li>● Upgrading approval gate and decision prompt</li>
              <li>○ Translate Antigravity network drop errors</li>
            </ul>
          </div>
        }
        afterTitle="After — Live TaskListTimelineRow"
        afterNote="Click header to collapse/expand"
        after={<TaskListTimelineRow key={taskMode} entry={labTasks.entry} defaultExpanded />}
      />

      <CompareSection
        id="lab-bgtasks"
        num="04"
        title="Background Process Instrument Bar"
        description="Flush composer-docked runner strip with live 3-bar activity equalizer, inline command name, elapsed clock, and fixed console popover."
        controls={
          <div className="craft-lab__seg">
            <button type="button" className={`craft-lab__seg-btn${bgMode === 'single' ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setBgMode('single')}>1 running</button>
            <button type="button" className={`craft-lab__seg-btn${bgMode === 'multi' ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setBgMode('multi')}>3 active (1 waiting)</button>
          </div>
        }
        beforeNote="Lonely oval pill wasting an entire row above composer"
        before={
          <>
            <div className="legacy-bg-strip">
              <span className="legacy-bg-pill">
                <span className="legacy-bg-dot" />
                <span>{bgMode === 'single' ? '1 background task' : '3 background tasks'}</span>
              </span>
            </div>
            <div className="legacy-composer-stub">Ask anything, or describe the change…</div>
          </>
        }
        afterTitle="After — Live BackgroundTasksPill"
        afterNote="Click runner bar to open anchored console"
        after={
          <div className="craft-lab__bg-stage">
            <BackgroundTasksPill threadId="lab-thread" previewTasks={bgTasks} />
            <div className="legacy-composer-stub">Ask anything, or describe the change…</div>
          </div>
        }
      />

      <CompareSection
        id="lab-approval"
        num="05"
        title="Approval / Permissions Console"
        description="Two-layer machined chassis with calibrated top telemetry hairline, deep obsidian shell frame, and physical high-contrast split actuator."
        controls={
          <div className="craft-lab__controls">
            <div className="craft-lab__seg">
              {(['command', 'sensitive', 'diff'] as const).map((s) => (
                <button key={s} type="button" className={`craft-lab__seg-btn${approvalScenario === s ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setApprovalScenario(s)}>
                  {s === 'command' ? 'Shell' : s === 'sensitive' ? 'Sensitive' : 'Unified Diff'}
                </button>
              ))}
            </div>
            <div className="craft-lab__seg">
              {(['inline', 'docked'] as const).map((v) => (
                <button key={v} type="button" className={`craft-lab__seg-btn${approvalVariant === v ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setApprovalVariant(v)}>
                  {v === 'inline' ? 'Inline' : 'Docked'}
                </button>
              ))}
            </div>
          </div>
        }
        beforeNote="Generic flat card + plain blue button"
        before={
          <div className="legacy-approval-card">
            <div className="craft-lab__warn-band"><Terminal size={13} /> <strong>Command</strong> · run_command</div>
            <strong className="craft-lab__title-sm">{LAB_APPROVALS[approvalScenario].title}</strong>
            <div className="legacy-approval-code">{LAB_APPROVALS[approvalScenario].detail?.slice(0, 120)}</div>
            <div className="legacy-approval-actions">
              <button type="button" className="legacy-btn-blue">Allow ▾</button>
              <div className="craft-lab__row-gap">
                <button type="button" className="legacy-btn-plain">Deny</button>
                <button type="button" className="legacy-btn-plain">Deny &amp; Stop</button>
              </div>
            </div>
          </div>
        }
        afterTitle="After — Live ChatApprovalCard"
        afterNote="Interactive split scope menu + copy"
        after={
          <>
            <ChatApprovalCard
              approval={LAB_APPROVALS[approvalScenario]}
              variant={approvalVariant}
              placement={approvalVariant}
              onChangePlacement={setApprovalVariant}
              onDecision={handleDecision}
            />
            {approvalReceipt ? <div className="craft-lab__receipt">{approvalReceipt}</div> : null}
          </>
        }
      />

      <CompareSection
        id="lab-questions"
        num="06"
        title="Agent Questions Decision Deck"
        description="Command-palette prompt with top continuous progress rail, 15px editorial question header, 3D mechanical keycaps, and inline custom bar."
        controls={
          <button type="button" className="craft-lab__nav-pill" onClick={() => { setQuestionKey((k) => k + 1); setQuestionReceipt(null); }}>
            Reset 3-step flow
          </button>
        }
        beforeNote="Flat stacked buttons + detached custom form"
        before={
          <div className="legacy-approval-card">
            <div className="craft-lab__row-between">
              <strong>{LAB_QUESTIONS[0].header}</strong>
              <span className="craft-lab__tertiary">1 of 3</span>
            </div>
            {LAB_QUESTIONS[0].options.map((opt, idx) => (
              <div key={opt} className="craft-lab__legacy-opt">
                <span>{idx + 1}</span>
                <span>{opt}</span>
              </div>
            ))}
          </div>
        }
        afterTitle="After — Live ComposerPendingUserInputPanel"
        afterNote="Click options or press keys 1–3"
        after={
          <>
            <ComposerPendingUserInputPanel
              key={questionKey}
              questions={LAB_QUESTIONS}
              onSubmit={(answers) => setQuestionReceipt(`Submitted: ${JSON.stringify(answers)}`)}
            />
            {questionReceipt ? <div className="craft-lab__receipt">{questionReceipt}</div> : null}
          </>
        }
      />

      <CompareSection
        id="lab-plan"
        num="07"
        title="Proposed Plan Blueprint Sheet"
        description="Clean document sheet (zero legacy cascade clobbering), generous recessed reading deck, semantic status pill, and unmistakable Implement hero CTA."
        controls={
          <div className="craft-lab__seg">
            {(['ready', 'implementing', 'revising', 'completed'] as const).map((st) => (
              <button key={st} type="button" className={`craft-lab__seg-btn${planStatus === st ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setPlanStatus(st)}>
                {st}
              </button>
            ))}
          </div>
        }
        beforeNote="Inline-styled header + 5 identical grey buttons"
        before={
          <div className="legacy-approval-card">
            <div className="craft-lab__row-between">
              <span>▸ Thread Surface Craft Upgrade &amp; Reliability Plan</span>
              <span className="craft-lab__tertiary">v2 · Ready</span>
            </div>
            <div className="craft-lab__muted-sm">Unify GitBranchMenu, upgrade hover actions, and translate Antigravity errors.</div>
            <div className="craft-lab__row-gap">
              <span className="legacy-btn-plain">Revise</span>
              <span className="legacy-btn-plain">Copy</span>
              <span className="legacy-btn-plain">New plan</span>
              <span className="legacy-btn-plain">Delegate</span>
              <span className="legacy-btn-plain">Implement</span>
            </div>
          </div>
        }
        afterTitle="After — Live ChatPlanPanel"
        afterNote="Interactive Delegate menu, Revise form & Copy"
        after={
          <>
            <ChatPlanPanel
              plan={labPlan}
              defaultExpanded
              onSend={(text, action) => setPlanReceipt(`Action: ${action?.kind ?? 'send'} — "${text.slice(0, 48)}"`)}
              onDismiss={() => setPlanReceipt('Plan dismissed')}
            />
            {planReceipt ? <div className="craft-lab__receipt">{planReceipt}</div> : null}
          </>
        }
      />

      <CompareSection
        id="lab-errors"
        num="08"
        title="Human-Friendly Antigravity & Network Errors"
        description="Translates cryptic transport drops (dial tcp, 503, stream interrupted) into clear EN/ES messages with collapsible raw logs and Retry."
        controls={
          <div className="craft-lab__seg">
            {(['timeout', 'unavailable', 'stream', 'quota'] as const).map((sc) => (
              <button key={sc} type="button" className={`craft-lab__seg-btn${errorScenario === sc ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setErrorScenario(sc)}>
                {sc === 'timeout' ? 'Connection Drop' : sc === 'unavailable' ? '503 Unavailable' : sc === 'stream' ? 'Stream Reset' : 'Quota Limit'}
              </button>
            ))}
          </div>
        }
        beforeNote="Raw cryptic Antigravity stderr dump"
        before={
          <div className="legacy-error-raw">
            <AlertCircle size={14} className="craft-lab__icon-top" />
            <span>{LAB_ERRORS[errorScenario].message}</span>
          </div>
        }
        afterTitle="After — Live ChatErrorCard + ThreadErrorBanner"
        afterNote="Switch EN/ES above to verify localization"
        after={
          <>
            <ChatErrorCard
              message={LAB_ERRORS[errorScenario].message}
              kind={LAB_ERRORS[errorScenario].kind}
              provider={LAB_ERRORS[errorScenario].provider}
              onRetry={() => setErrorReceipt(`Retry triggered for ${errorScenario}`)}
            />
            <ThreadErrorBanner
              failure={LAB_ERRORS[errorScenario]}
              onDismiss={() => setErrorReceipt('Banner dismissed')}
              onResume={() => setErrorReceipt(`Banner retry triggered for ${errorScenario}`)}
            />
            {errorReceipt ? <div className="craft-lab__receipt">{errorReceipt}</div> : null}
          </>
        }
      />

      <CompareSection
        id="lab-header"
        num="09"
        title="Clean Thread Header (Top Model Pill Removed)"
        description="Removes the redundant model name pill from SingleThreadHeader so project, branch, and title have clean breathing room."
        beforeNote="Redundant model badge cluttering top bar"
        before={
          <div className="legacy-header-bar">
            <strong>kite · feat/blood-browser · Thread title</strong>
            <span className="legacy-model-pill">Gemini Neon</span>
          </div>
        }
        afterTitle="After — Streamlined SingleThreadHeader"
        afterNote="Model stays only in composer selector"
        after={
          <div className="legacy-header-bar">
            <div className="craft-lab__header-left">
              <strong>kite</strong>
              <GitBranchMenu
                currentBranch={currentBranch}
                branches={branches}
                placement="bottom"
                triggerVariant="header"
                onSelectBranch={setCurrentBranch}
              />
              <span className="craft-lab__header-title">Thread craft upgrade</span>
            </div>
            <span className="craft-lab__status-dot" />
          </div>
        }
      />

      <CompareSection
        id="lab-mini"
        num="10"
        title="Unified Sibling Mini-Actions"
        description="Consistent 26px surgical micro-action buttons across markdown code block copy headers and queued prompt rows."
        beforeNote="Unstyled bare text Copy button in code bar"
        before={
          <div className="craft-lab__codeblock-demo">
            <div className="craft-lab__legacy-codebar">
              <span className="craft-lab__mono">typescript</span>
              <span>Copy</span>
            </div>
            <pre>{`notifyThreadsChanged();\nsetThreadsMap((prev) => ({ ...prev, [id]: updated }));`}</pre>
          </div>
        }
        afterTitle="After — Unified 26px Micro-Actions"
        afterNote="Code block copy + live QueuedRunsControl"
        after={
          <>
            <div className="craft-lab__codeblock-demo">
              <div className="md-codeblock__bar">
                <span className="md-codeblock__lang">typescript</span>
                <button
                  type="button"
                  className="md-codeblock__copy"
                  onClick={() => {
                    setCodeCopied(true);
                    window.setTimeout(() => setCodeCopied(false), 1500);
                  }}
                >
                  {codeCopied ? <Check size={12} /> : <Copy size={12} />}
                  <span>{codeCopied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre>{`notifyThreadsChanged();\nsetThreadsMap((prev) => ({ ...prev, [id]: updated }));`}</pre>
            </div>
            <QueuedRunsControl
              rows={queuedRuns}
              expanded={false}
              onToggle={() => {}}
              onSendNow={() => {}}
              onEdit={() => {}}
              onRemove={(id) => setQueuedRuns((prev) => prev.filter((r) => r.id !== id))}
            />
          </>
        }
      />

      <CompareSection
        id="lab-argos"
        num="11"
        title="Argos Collapsed StatusBar Mark"
        description="Replaces the glossy 3D blue ball with a crisp geometric Kite-diamond aperture reticle that sits quietly in the 26px StatusBar and rotates into an illuminated accent lock when active."
        controls={
          <div className="craft-lab__seg">
            <button type="button" className={`craft-lab__seg-btn${!argosActive ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setArgosActive(false)}>Idle</button>
            <button type="button" className={`craft-lab__seg-btn${argosActive ? ' craft-lab__seg-btn--active' : ''}`} onClick={() => setArgosActive(true)}>Active</button>
          </div>
        }
        beforeNote="Glossy radial blue ball + white specular dot"
        before={
          <div className="craft-lab__argos-stack">
            <div className="legacy-statusbar-strip">
              <span>matias · kite</span>
              <div className="legacy-statusbar-icons">
                <LayoutGrid size={11} />
                <span>42%</span>
                <span className="legacy-blue-orb" />
                <Bell size={12} />
              </div>
            </div>
            <div className="craft-lab__argos-loupe">
              <span className="craft-lab__pane-note">2× detail</span>
              <span className="craft-lab__argos-zoom">
                <span className="craft-lab__argos-zoom-inner"><span className="legacy-blue-orb" /></span>
              </span>
            </div>
          </div>
        }
        afterTitle="After — Live Kite-Diamond Reticle"
        afterNote="Click reticle to toggle active rotation"
        after={
          <div className="craft-lab__argos-stack">
            <div className="legacy-statusbar-strip">
              <span>matias · kite</span>
              <div className="legacy-statusbar-icons">
                <LayoutGrid size={11} />
                <span>42%</span>
                <button
                  type="button"
                  className={`kite-statusbar-btn kite-statusbar-operator-btn zed-toggle-button${
                    argosActive ? ' kite-statusbar-btn--active zed-toggle-button--active' : ''
                  }`}
                  aria-pressed={argosActive}
                  onClick={() => setArgosActive((v) => !v)}
                  title="Toggle Argos Assistant"
                >
                  <span className="zed-mini-orb" data-active={argosActive ? 'true' : 'false'} aria-hidden="true" />
                </button>
                <Bell size={12} />
              </div>
            </div>
            <div className="craft-lab__argos-loupe">
              <span className="craft-lab__pane-note">2× detail ({argosActive ? 'active 135°' : 'idle 45°'})</span>
              <button
                type="button"
                className="craft-lab__argos-zoom craft-lab__argos-zoom--btn"
                aria-label="Toggle Argos active preview"
                onClick={() => setArgosActive((v) => !v)}
              >
                <span className="craft-lab__argos-zoom-inner">
                  <span className="zed-mini-orb" data-active={argosActive ? 'true' : 'false'} aria-hidden="true" />
                </span>
              </button>
            </div>
          </div>
        }
      />
    </div>
  );
};
