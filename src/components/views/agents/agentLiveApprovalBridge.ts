import type { ApprovalDecision } from '../chat/ChatApprovalCard';
import type { ApprovalRequest } from '../chat/types';

export const AGENT_LIVE_APPROVAL_EVENT = 'kite:agent-live-approval';
export const AGENT_LIVE_APPROVAL_DECISION_EVENT = 'kite:agent-live-approval-decision';

export interface AgentLiveApprovalState {
  agentId: string;
  threadId: string | null;
  approval: ApprovalRequest | null;
}

export interface AgentLiveApprovalDecisionDetail {
  agentId: string;
  threadId: string | null;
  decision: ApprovalDecision;
  requestId: string;
}

const liveApprovalsByAgent = new Map<string, AgentLiveApprovalState>();

export function getAgentLiveApproval(agentId: string): AgentLiveApprovalState | null {
  return liveApprovalsByAgent.get(agentId) ?? null;
}

export function publishAgentLiveApproval(state: AgentLiveApprovalState): void {
  if (!state.agentId) return;
  if (state.approval) {
    liveApprovalsByAgent.set(state.agentId, state);
  } else {
    liveApprovalsByAgent.delete(state.agentId);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<AgentLiveApprovalState>(AGENT_LIVE_APPROVAL_EVENT, {
        detail: state,
      }),
    );
  }
}

export function dispatchAgentLiveApprovalDecision(detail: AgentLiveApprovalDecisionDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<AgentLiveApprovalDecisionDetail>(AGENT_LIVE_APPROVAL_DECISION_EVENT, {
      detail,
    }),
  );
}
