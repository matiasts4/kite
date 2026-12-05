import {
  resolvePackArchetype,
  type PackArchetypeId,
} from '../../../lib/packCharacters';
import type {
  SubagentRun,
  SwarmBoardPost,
  SwarmMember,
  SwarmOverviewAction,
  SwarmOverviewRef,
  SwarmOverviewWorkstream,
  SwarmState,
} from '../../../types';
import { isStallPost } from './swarmBoardHelpers';

export type LivingMemberStatus =
  | 'working'
  | 'waiting_on'
  | 'needs_you'
  | 'issue'
  | 'done'
  | 'parked'
  | 'retired'
  | 'unborn';

export interface SwarmLivingMember {
  key: string;
  rawName: string;
  isCoordinator: boolean;
  isRoleWorker: boolean;
  member: SwarmMember;
  archetype: PackArchetypeId;
  status: LivingMemberStatus;
  briefTitle: string;
  nowLine: string;
  liveActivity: string | null;
  waitingOn: string | null;
  waitingSeq: number | null;
  lastSeq: number | null;
  postCount: number;
  unreadCount: number;
  stepCount: number;
  childThreadId: string | null;
}

export interface SwarmLivingAttentionItem {
  id: string;
  wait: 'you' | 'coordinator' | 'issue';
  kind: string;
  severity: 'high' | 'med' | 'low';
  title: string;
  why?: string;
  member: string;
  childThreadId?: string | null;
  seq?: number | null;
  refs?: SwarmOverviewRef[];
  actions?: SwarmOverviewAction[];
  isSystem: boolean;
}

export interface SwarmLivingWorkstream {
  id: string;
  title: string;
  owners: string[];
  state: 'running' | 'blocked' | 'queued' | 'done';
  rawState: SwarmOverviewWorkstream['state'];
  note: string;
  waitingOn: string | null;
  seq: number | null;
  refs?: SwarmOverviewRef[];
  actions?: SwarmOverviewAction[];
}

export interface SwarmTerritoryCell {
  id: string;
  title: string;
  goal: string;
  members: string[];
  total: number;
  done: number;
  aggregateTone: 'bad' | 'warn' | 'busy' | 'ok' | '';
}

export interface SwarmMessageBeam {
  seq: number;
  from: string;
  to: string[];
  channel: string;
  isAll: boolean;
  text: string;
}

export interface SwarmLivingModel {
  title: string;
  headline: string;
  goal: { title: string; line: string } | null;
  phaseLabel: string;
  phaseIndex: number | null;
  phaseTotal: number | null;
  headSeq: number;
  isStarting: boolean;
  isFinished: boolean;
  stallBanner: { seq: number; author: string; text: string } | null;
  needsYou: SwarmLivingAttentionItem[];
  waitingOnCoordinator: SwarmLivingAttentionItem[];
  issues: SwarmLivingAttentionItem[];
  workstreams: SwarmLivingWorkstream[];
  progress: {
    done: number;
    running: number;
    blocked: number;
    queued: number;
    total: number;
    ratio: number;
  };
  membersByKey: Map<string, SwarmLivingMember>;
  coordinator: SwarmLivingMember;
  activeWorkers: SwarmLivingMember[];
  standbyWorkers: SwarmLivingMember[];
  retiredWorkers: SwarmLivingMember[];
  territoryCells: SwarmTerritoryCell[];
  latestBeam: SwarmMessageBeam | null;
}

const DONE_TAG_RE = /^(@[A-Za-z0-9_-]+[\s,:–—-]*)*(?:\*\*|\*|`|_)?\[done\]/i;
const ASK_TEXT_RE = /\?|could you|can you|please|ping me|waiting on/i;
const ISSUE_KINDS = new Set(['failure', 'stuck', 'error', 'quota']);
const ROLE_NAME_RE = /^(?:narrator|monitor)(?:-\d+)?$/i;

function clipWords(raw: string, maxWords: number): string {
  const words = raw.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length <= maxWords) return words.join(' ').replace(/[.:]+$/, '');
  return `${words.slice(0, maxWords).join(' ').replace(/[,;:.]+$/, '')}…`;
}

function cleanPostLine(raw: string): string {
  return raw
    .replace(/^(@#?[A-Za-z0-9_-]+[\s,:–—-]*)+/, '')
    .replace(/^(?:\*\*|\*|`|_)*\[(?:done|stall)\](?:\*\*|\*|`|_)*[\s:,–—-]*/i, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isRoleMember(m: SwarmMember): boolean {
  const sr = (m.systemRole ?? '').trim().toLowerCase();
  if (sr === 'narrator' || sr === 'monitor') return true;
  return ROLE_NAME_RE.test(m.name);
}

function extractPostTargets(post: SwarmBoardPost): { targets: string[]; isAll: boolean } {
  const out = new Set<string>();
  let isAll = false;
  for (const raw of post.mentions ?? []) {
    const clean = raw.trim().replace(/^@/, '').toLowerCase();
    if (!clean) continue;
    if (clean === 'all') isAll = true;
    else out.add(clean);
  }
  const inline = post.text.match(/@[A-Za-z0-9_-]+/g) ?? [];
  for (const token of inline) {
    const clean = token.slice(1).toLowerCase();
    if (clean === 'all') isAll = true;
    else out.add(clean);
  }
  return { targets: Array.from(out), isAll };
}

export function buildSwarmLivingModel(
  swarmState: SwarmState,
  subagentRuns?: SubagentRun[] | null,
  replaySeq?: number | null,
): SwarmLivingModel {
  const allPosts = swarmState.posts ?? [];
  const visiblePosts =
    typeof replaySeq === 'number'
      ? allPosts.filter((p) => p.seq <= replaySeq)
      : allPosts;
  const headSeq = visiblePosts.reduce((max, p) => (p.seq > max ? p.seq : max), 0);

  const rawMembers = swarmState.members ?? [];
  const runs = subagentRuns ?? [];
  const view =
    swarmState.viewJson &&
    typeof swarmState.viewJson === 'object' &&
    !Array.isArray(swarmState.viewJson)
      ? swarmState.viewJson
      : null;
  const sysAtt = Array.isArray(swarmState.systemAttention) ? swarmState.systemAttention : [];

  const postCountByAuthor = new Map<string, number>();
  const lastPostByAuthor = new Map<string, SwarmBoardPost>();
  const lastInboundByTarget = new Map<string, SwarmBoardPost>();
  const bornKeys = new Set<string>(['coordinator']);
  let lastStallPost: SwarmBoardPost | null = null;
  let lastTeamPost: SwarmBoardPost | null = null;

  for (const post of visiblePosts) {
    const authorKey = (post.author || 'coordinator').trim().toLowerCase();
    bornKeys.add(authorKey);
    postCountByAuthor.set(authorKey, (postCountByAuthor.get(authorKey) ?? 0) + 1);
    lastPostByAuthor.set(authorKey, post);
    const { targets } = extractPostTargets(post);
    for (const t of targets) {
      bornKeys.add(t);
      lastInboundByTarget.set(t, post);
    }
    if (isStallPost(post.text)) {
      lastStallPost = post;
    } else if (!ROLE_NAME_RE.test(authorKey)) {
      lastTeamPost = post;
    }
  }

  const lastPostOverall = visiblePosts[visiblePosts.length - 1] ?? null;
  const nonRoleMembers = rawMembers.filter((m) => !isRoleMember(m));
  const anyWorkingLive = nonRoleMembers.some(
    (m) => m.state !== 'killed' && m.state === 'working',
  );
  const hasLiveSysAlert = sysAtt.length > 0;
  const isFinished =
    typeof replaySeq !== 'number' &&
    !anyWorkingLive &&
    !hasLiveSysAlert &&
    Boolean(
      lastTeamPost &&
        (lastTeamPost.author || 'coordinator').toLowerCase() === 'coordinator' &&
        DONE_TAG_RE.test(lastTeamPost.text),
    );

  // Build normalized attention buckets
  const needsYou: SwarmLivingAttentionItem[] = [];
  const waitingOnCoordinator: SwarmLivingAttentionItem[] = [];
  const issues: SwarmLivingAttentionItem[] = [];
  const issueByMember = new Map<string, SwarmLivingAttentionItem>();
  const askByMember = new Map<string, SwarmLivingAttentionItem>();

  if (!isFinished) {
    for (const s of sysAtt) {
      const mKey = (s.member || 'coordinator').toLowerCase();
      const item: SwarmLivingAttentionItem = {
        id: s.id || `sys-${mKey}-${s.kind}`,
        wait: mKey === 'coordinator' ? 'you' : 'issue',
        kind: s.kind,
        severity: 'high',
        title:
          s.kind === 'quota'
            ? `@${s.member} ran out of quota`
            : s.kind === 'stuck'
              ? `@${s.member} looks stuck`
              : `@${s.member} hit an error`,
        why: s.text || s.detail || undefined,
        member: s.member,
        childThreadId: s.childThreadId ?? null,
        seq: headSeq || null,
        isSystem: true,
      };
      if (item.wait === 'you') needsYou.push(item);
      else {
        issues.push(item);
        if (!issueByMember.has(mKey)) issueByMember.set(mKey, item);
      }
    }

    const viewAtt = Array.isArray(view?.attention) ? view.attention : [];
    for (const a of viewAtt) {
      if (!a || typeof a !== 'object' || !a.title) continue;
      const refs = Array.isArray(a.refs) ? a.refs : [];
      const memRef = refs.find((r) => r && typeof r.member === 'string' && r.member.trim());
      const seqRef = refs.find((r) => r && typeof r.seq === 'number');
      const mName = memRef?.member?.replace(/^@/, '') || 'coordinator';
      const mKey = mName.toLowerCase();
      const wait: 'you' | 'coordinator' | 'issue' =
        ISSUE_KINDS.has(a.kind)
          ? 'issue'
          : mKey === 'coordinator' && a.kind !== 'fyi'
            ? 'you'
            : 'coordinator';
      const item: SwarmLivingAttentionItem = {
        id: a.id || `att-${mKey}-${a.title.slice(0, 16)}`,
        wait,
        kind: a.kind,
        severity: a.severity === 'high' || a.severity === 'med' ? a.severity : 'low',
        title: a.title,
        why: a.why,
        member: mName,
        seq: seqRef?.seq ?? null,
        refs,
        actions: Array.isArray(a.actions) ? a.actions : undefined,
        isSystem: false,
      };
      if (wait === 'you') needsYou.push(item);
      else if (wait === 'issue') {
        issues.push(item);
        if (!issueByMember.has(mKey)) issueByMember.set(mKey, item);
      } else if (a.kind !== 'fyi') {
        waitingOnCoordinator.push(item);
        if (!askByMember.has(mKey)) askByMember.set(mKey, item);
      }
    }
  }

  const stallBanner =
    !isFinished &&
    !anyWorkingLive &&
    needsYou.length === 0 &&
    lastStallPost &&
    (!lastTeamPost || lastStallPost.seq >= lastTeamPost.seq)
      ? {
          seq: lastStallPost.seq,
          author: lastStallPost.author || 'monitor',
          text: clipWords(cleanPostLine(lastStallPost.text) || lastStallPost.text, 28),
        }
      : null;

  // Build Living Members map
  const membersByKey = new Map<string, SwarmLivingMember>();
  const coordLastPost = lastPostByAuthor.get('coordinator') ?? null;
  const coordLiveStatus: LivingMemberStatus =
    needsYou.length > 0
      ? 'needs_you'
      : anyWorkingLive
        ? 'working'
        : 'parked';

  const coordinator: SwarmLivingMember = {
    key: 'coordinator',
    rawName: 'coordinator',
    isCoordinator: true,
    isRoleWorker: false,
    member: {
      name: 'coordinator',
      role: 'Coordinator',
      model: swarmState.coordinatorModel ?? null,
      state: coordLiveStatus === 'working' ? 'working' : 'waiting',
      channels: ['main'],
    },
    archetype: 'alpha',
    status: coordLiveStatus,
    briefTitle: 'Coordinator',
    nowLine: coordLastPost
      ? clipWords(cleanPostLine(coordLastPost.text), 12)
      : 'Coordinating La Manada',
    liveActivity: anyWorkingLive ? 'Coordinating active pack workers' : null,
    waitingOn: null,
    waitingSeq: null,
    lastSeq: coordLastPost?.seq ?? null,
    postCount: postCountByAuthor.get('coordinator') ?? 0,
    unreadCount: 0,
    stepCount: 0,
    childThreadId: null,
  };
  membersByKey.set('coordinator', coordinator);

  for (const member of rawMembers) {
    const key = member.name.trim().toLowerCase();
    if (!key || key === 'coordinator') continue;
    const matchedRun = runs.find(
      (r) =>
        (member.subagentId && r.subagentId === member.subagentId) ||
        (member.childThreadId && r.childThreadId === member.childThreadId) ||
        r.swarmMemberName?.toLowerCase() === key,
    );
    const lp = lastPostByAuthor.get(key) ?? null;
    const li = lastInboundByTarget.get(key) ?? null;
    const roleWorker = isRoleMember(member);
    const hasIssue = !isFinished && member.state !== 'killed' && (issueByMember.has(key) || Boolean(member.failureMessage));
    const ask = !isFinished && member.state !== 'killed' ? askByMember.get(key) : null;

    let status: LivingMemberStatus = 'parked';
    let waitingOn: string | null = null;
    let waitingSeq: number | null = null;

    if (typeof replaySeq === 'number') {
      if (!bornKeys.has(key)) {
        status = 'unborn';
      } else if (lp && DONE_TAG_RE.test(lp.text)) {
        status = 'done';
      } else if (li && (!lp || li.seq > lp.seq)) {
        status = 'working';
      } else if (lp && ASK_TEXT_RE.test(lp.text)) {
        const { targets } = extractPostTargets(lp);
        if (targets.length > 0) {
          status = 'waiting_on';
          waitingOn = targets[0];
          waitingSeq = lp.seq;
        }
      } else if (lp && headSeq - lp.seq <= 2) {
        status = 'working';
      } else {
        status = 'parked';
      }
    } else if (member.state === 'killed') {
      status = 'retired';
    } else if (hasIssue) {
      status = 'issue';
    } else if (member.state === 'working') {
      status = 'working';
    } else if (ask) {
      status = 'waiting_on';
      waitingOn = 'coordinator';
      waitingSeq = ask.seq ?? null;
    } else if (lp && !isFinished && ASK_TEXT_RE.test(lp.text)) {
      const { targets } = extractPostTargets(lp);
      if (targets.length > 0) {
        const targetLast = lastPostByAuthor.get(targets[0]);
        if (!targetLast || targetLast.seq < lp.seq) {
          status = 'waiting_on';
          waitingOn = targets[0];
          waitingSeq = lp.seq;
        }
      }
    } else if (isFinished || (lp && DONE_TAG_RE.test(lp.text))) {
      status = 'done';
    }

    const liveActivity =
      status === 'working'
        ? (member.currentActivity || matchedRun?.latestActivity || null)
        : null;
    const nowLine =
      liveActivity ||
      (member.failureMessage && status === 'issue' ? member.failureMessage : '') ||
      (lp ? clipWords(cleanPostLine(lp.text), 12) : '') ||
      (member.role || member.brief ? clipWords(member.role || member.brief || '', 10) : 'Standing by');

    const lastRead = member.lastReadSeq ?? 0;
    const subscribed = new Set((member.channels ?? ['main']).map((c) => c.toLowerCase()));
    const unreadCount = allPosts.filter((p) => {
      if (p.seq <= lastRead) return false;
      if ((p.author || '').toLowerCase() === key) return false;
      const ch = (p.channel || 'main').replace(/^#/, '').toLowerCase();
      return subscribed.size === 0 || subscribed.has(ch) || subscribed.has('*');
    }).length;

    const living: SwarmLivingMember = {
      key,
      rawName: member.name,
      isCoordinator: false,
      isRoleWorker: roleWorker,
      member,
      archetype: resolvePackArchetype({
        name: member.name,
        role: member.role,
        systemRole: member.systemRole,
      }),
      status,
      briefTitle: clipWords(member.role || member.brief || `@${member.name}`, 8),
      nowLine,
      liveActivity,
      waitingOn,
      waitingSeq,
      lastSeq: lp?.seq ?? null,
      postCount: postCountByAuthor.get(key) ?? 0,
      unreadCount,
      stepCount: matchedRun?.stepCount ?? 0,
      childThreadId: member.childThreadId ?? matchedRun?.childThreadId ?? null,
    };
    membersByKey.set(key, living);
  }

  // Synthesize workstreams (view.json wins; fallback derives from team members)
  const rawViewWs = Array.isArray(view?.workstreams) ? view.workstreams : [];
  let workstreams: SwarmLivingWorkstream[] = rawViewWs
    .filter((w): w is SwarmOverviewWorkstream => Boolean(w && typeof w === 'object' && w.title))
    .map((w, idx) => {
      const owners = (Array.isArray(w.owners) ? w.owners : [])
        .map((o) => String(o).replace(/^@/, '').toLowerCase())
        .filter((o) => membersByKey.has(o));
      const effectiveOwners = owners.length > 0 ? owners : ['coordinator'];
      const refs = Array.isArray(w.refs) ? w.refs : [];
      const seqRef = refs.find((r) => r && typeof r.seq === 'number');
      let state: SwarmLivingWorkstream['state'] =
        w.state === 'done'
          ? 'done'
          : w.state === 'blocked' || w.state === 'failed'
            ? 'blocked'
            : w.state === 'queued'
              ? 'queued'
              : 'running';
      let waitingOn: string | null = null;
      if (state === 'running') {
        for (const o of effectiveOwners) {
          const m = membersByKey.get(o);
          if (m?.status === 'waiting_on') {
            state = 'blocked';
            waitingOn = m.waitingOn;
            break;
          }
          if (m?.status === 'issue') {
            state = 'blocked';
            break;
          }
        }
      }
      if (isFinished && w.state !== 'failed') state = 'done';
      return {
        id: w.id || `ws-${idx}`,
        title: w.title,
        owners: effectiveOwners,
        state,
        rawState: w.state,
        note: w.note || '',
        waitingOn,
        seq: seqRef?.seq ?? null,
        refs,
        actions: Array.isArray(w.actions) ? w.actions : undefined,
      };
    });

  if (workstreams.length === 0) {
    workstreams = Array.from(membersByKey.values())
      .filter((m) => !m.isCoordinator && !m.isRoleWorker)
      .map((m) => {
        const state: SwarmLivingWorkstream['state'] =
          m.status === 'done' || m.status === 'retired'
            ? 'done'
            : m.status === 'issue' || m.status === 'waiting_on'
              ? 'blocked'
              : m.status === 'working'
                ? 'running'
                : 'queued';
        return {
          id: m.key,
          title: m.briefTitle,
          owners: [m.key],
          state,
          rawState:
            state === 'done'
              ? 'done'
              : state === 'blocked'
                ? 'blocked'
                : state === 'running'
                  ? 'active'
                  : 'queued',
          note: m.nowLine,
          waitingOn: m.waitingOn,
          seq: m.lastSeq,
        };
      });
  }

  const progress = {
    done: workstreams.filter((w) => w.state === 'done').length,
    running: workstreams.filter((w) => w.state === 'running').length,
    blocked: workstreams.filter((w) => w.state === 'blocked').length,
    queued: workstreams.filter((w) => w.state === 'queued').length,
    total: workstreams.length,
    ratio:
      workstreams.length > 0
        ? workstreams.filter((w) => w.state === 'done').length / workstreams.length
        : 0,
  };

  // Partition members cleanly for Members tab
  const teamMembers = Array.from(membersByKey.values()).filter((m) => !m.isCoordinator);
  const activeWorkers = teamMembers.filter(
    (m) =>
      m.status === 'working' ||
      m.status === 'issue' ||
      m.status === 'waiting_on' ||
      m.status === 'needs_you',
  );
  const standbyWorkers = teamMembers.filter(
    (m) => m.status === 'parked' || m.status === 'done' || m.status === 'unborn',
  );
  const retiredWorkers = teamMembers.filter((m) => m.status === 'retired');

  // Build Territory Cells (viewJson.threads if present, else state-grouped cells)
  const territoryCells: SwarmTerritoryCell[] = [];
  const rawThreads = Array.isArray(view?.threads) ? view.threads : [];
  const taskWorkers = teamMembers.filter((m) => !m.isRoleWorker);

  const computeTone = (names: string[]): SwarmTerritoryCell['aggregateTone'] => {
    const statuses = names.map((k) => membersByKey.get(k)?.status);
    if (statuses.includes('issue')) return 'bad';
    if (statuses.includes('waiting_on') || statuses.includes('needs_you')) return 'warn';
    if (statuses.includes('working')) return 'busy';
    if (names.length > 0 && statuses.every((s) => s === 'done' || s === 'retired')) return 'ok';
    return '';
  };

  if (rawThreads.length > 0) {
    const wsById = new Map(workstreams.map((w) => [w.id, w]));
    const homed = new Set<string>();
    for (let i = 0; i < rawThreads.length; i += 1) {
      const th = rawThreads[i];
      if (!th || !th.title || !Array.isArray(th.workstreams)) continue;
      const cellWs = th.workstreams
        .map((id) => wsById.get(id))
        .filter((w): w is SwarmLivingWorkstream => Boolean(w));
      const cellMembers: string[] = [];
      for (const w of cellWs) {
        for (const o of w.owners) {
          if (o !== 'coordinator' && !homed.has(o) && membersByKey.has(o)) {
            cellMembers.push(o);
            homed.add(o);
          }
        }
      }
      territoryCells.push({
        id: th.id || `thread-${i}`,
        title: th.title,
        goal: th.goal || '',
        members: cellMembers,
        total: cellWs.length || cellMembers.length,
        done: cellWs.filter((w) => w.state === 'done').length,
        aggregateTone: computeTone(cellMembers),
      });
    }
    const leftovers = taskWorkers
      .filter((m) => !homed.has(m.key) && m.status !== 'retired')
      .map((m) => m.key);
    if (leftovers.length > 0) {
      territoryCells.push({
        id: '_other',
        title: 'Other',
        goal: '',
        members: leftovers,
        total: leftovers.length,
        done: leftovers.filter((k) => {
          const st = membersByKey.get(k)?.status;
          return st === 'done' || st === 'retired';
        }).length,
        aggregateTone: computeTone(leftovers),
      });
    }
  } else {
    const buckets: Array<{ id: string; title: string; pick: (m: SwarmLivingMember) => boolean }> = [
      { id: '_working', title: 'Working', pick: (m) => m.status === 'working' },
      {
        id: '_waiting',
        title: 'Waiting',
        pick: (m) => m.status === 'waiting_on' || m.status === 'issue' || m.status === 'needs_you',
      },
      { id: '_resting', title: 'Standing by', pick: (m) => m.status === 'parked' },
      { id: '_done', title: 'Done', pick: (m) => m.status === 'done' || m.status === 'retired' },
    ];
    for (const b of buckets) {
      const members = taskWorkers.filter(b.pick).map((m) => m.key);
      if (members.length === 0) continue;
      territoryCells.push({
        id: b.id,
        title: b.title,
        goal: '',
        members,
        total: members.length,
        done: b.id === '_done' ? members.length : 0,
        aggregateTone: computeTone(members),
      });
    }
  }

  // Starting / Onboarding state: no narrator view, no attention, no worker has posted yet
  const anyWorkerPosted = Array.from(lastPostByAuthor.keys()).some(
    (k) => k !== 'coordinator' && !ROLE_NAME_RE.test(k),
  );
  const isStarting =
    !isFinished &&
    !view &&
    !swarmState.viewHtml &&
    needsYou.length === 0 &&
    issues.length === 0 &&
    !stallBanner &&
    !anyWorkerPosted;

  let latestBeam: SwarmMessageBeam | null = null;
  if (lastPostOverall) {
    const from = (lastPostOverall.author || 'coordinator').trim().toLowerCase();
    const { targets, isAll } = extractPostTargets(lastPostOverall);
    const resolvedTargets = isAll
      ? Array.from(membersByKey.keys()).filter((k) => k !== from && !membersByKey.get(k)?.isRoleWorker)
      : targets.filter((t) => membersByKey.has(t));
    latestBeam = {
      seq: lastPostOverall.seq,
      from,
      to: resolvedTargets,
      channel: (lastPostOverall.channel || 'main').replace(/^#/, ''),
      isAll,
      text: clipWords(cleanPostLine(lastPostOverall.text), 14),
    };
  }

  const phaseObj =
    view?.phase && typeof view.phase === 'object' && !Array.isArray(view.phase)
      ? view.phase
      : null;
  const goalObj =
    view?.goal && typeof view.goal === 'object' && !Array.isArray(view.goal) && view.goal.title
      ? { title: String(view.goal.title), line: String(view.goal.line ?? '') }
      : null;

  return {
    title: swarmState.title || 'KiteSwarm · La Manada',
    headline: view?.headline || goalObj?.line || '',
    goal: goalObj,
    phaseLabel: phaseObj?.label || (isFinished ? 'Done' : anyWorkingLive ? 'In progress' : 'Standing by'),
    phaseIndex: typeof phaseObj?.index === 'number' ? phaseObj.index : null,
    phaseTotal: typeof phaseObj?.total === 'number' ? phaseObj.total : null,
    headSeq,
    isStarting,
    isFinished,
    stallBanner,
    needsYou,
    waitingOnCoordinator,
    issues,
    workstreams,
    progress,
    membersByKey,
    coordinator,
    activeWorkers,
    standbyWorkers,
    retiredWorkers,
    territoryCells,
    latestBeam,
  };
}
