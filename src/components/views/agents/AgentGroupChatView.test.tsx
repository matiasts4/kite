import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { AgentProfile } from '../../../types';
import type { AgentGroupMessage, AgentGroupRoom } from '../../../lib/ipc/agentGroups';
import { AgentGroupChatView } from './AgentGroupChatView';
import { AgentGroupCreateModal } from './AgentGroupCreateModal';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const mockCreateAgentGroup = vi.fn();
const mockUpdateAgentGroup = vi.fn();
const mockDeleteAgentGroup = vi.fn();
const mockLoadAgentGroupMessages = vi.fn();
const mockPostAgentGroupMessage = vi.fn();
const mockStopAgentGroupCascade = vi.fn();

vi.mock('../../../lib/ipc/agentItems', () => ({
  stopAgentGroupCascade: (...args: unknown[]) => mockStopAgentGroupCascade(...args),
}));

vi.mock('../../../lib/ipc/agentGroups', () => ({
  createAgentGroup: (...args: unknown[]) => mockCreateAgentGroup(...args),
  updateAgentGroup: (...args: unknown[]) => mockUpdateAgentGroup(...args),
  deleteAgentGroup: (...args: unknown[]) => mockDeleteAgentGroup(...args),
  loadAgentGroupMessages: (...args: unknown[]) => mockLoadAgentGroupMessages(...args),
  postAgentGroupMessage: (...args: unknown[]) => mockPostAgentGroupMessage(...args),
}));

const AGENT_ORION: AgentProfile = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Orion',
  engine: 'antigravity',
  avatar: null,
  createdAtUnixMs: 1_700_000_000_000,
  pinned: true,
  order: 0,
};

const AGENT_SHIP_GUARD: AgentProfile = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Ship Guard',
  engine: 'claude-code',
  avatar: null,
  createdAtUnixMs: 1_700_000_000_000,
  pinned: false,
  order: 1,
};

const AGENT_ARCHITECT: AgentProfile = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Discovery Architect',
  engine: 'codex',
  avatar: null,
  createdAtUnixMs: 1_700_000_000_000,
  pinned: false,
  order: 2,
};

const ALL_AGENTS = [AGENT_ORION, AGENT_SHIP_GUARD, AGENT_ARCHITECT];

const SAMPLE_ROOM: AgentGroupRoom = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Release Council',
  description: 'Multi-agent release readiness review',
  memberAgentIds: [AGENT_ORION.id, AGENT_SHIP_GUARD.id],
  workspaceId: 'ws-1',
  createdAtUnixMs: 1_700_000_000_000,
  updatedAtUnixMs: 1_700_000_000_000,
};

describe('AgentGroupCreateModal & AgentGroupChatView (S2)', () => {
  beforeEach(() => {
    mockCreateAgentGroup.mockReset();
    mockUpdateAgentGroup.mockReset();
    mockDeleteAgentGroup.mockReset();
    mockLoadAgentGroupMessages.mockReset();
    mockPostAgentGroupMessage.mockReset();
    mockStopAgentGroupCascade.mockReset();
    Element.prototype.scrollIntoView = vi.fn();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('validates room name and minimum 2 members before creating a group room', async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    mockCreateAgentGroup.mockResolvedValue(SAMPLE_ROOM);

    render(
      <AgentGroupCreateModal
        isOpen={true}
        agents={ALL_AGENTS}
        workspaceId="ws-1"
        onClose={onClose}
        onSaved={onSaved}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create Room' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a room name.');
    expect(mockCreateAgentGroup).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'Release Council' },
    });

    // Select only 1 member -> validation error blocks creation.
    fireEvent.click(screen.getByLabelText(/Orion/i));
    fireEvent.click(screen.getByRole('button', { name: 'Create Room' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Select at least 2 member agents for a group room.'
    );
    expect(mockCreateAgentGroup).not.toHaveBeenCalled();

    // Select 2nd member -> creates room.
    fireEvent.click(screen.getByLabelText(/Ship Guard/i));
    fireEvent.click(screen.getByRole('button', { name: 'Create Room' }));

    await waitFor(() => {
      expect(mockCreateAgentGroup).toHaveBeenCalledWith({
        name: 'Release Council',
        description: '',
        memberAgentIds: [AGENT_ORION.id, AGENT_SHIP_GUARD.id],
        workspaceId: 'ws-1',
        replyMode: 'mentions',
      });
    });
    expect(onSaved).toHaveBeenCalledWith(SAMPLE_ROOM);
    expect(onClose).toHaveBeenCalled();
  });

  it('supports editing an existing room via AgentGroupCreateModal', async () => {
    const updatedRoom: AgentGroupRoom = {
      ...SAMPLE_ROOM,
      name: 'Release Council v2',
      memberAgentIds: [AGENT_ORION.id, AGENT_SHIP_GUARD.id, AGENT_ARCHITECT.id],
    };
    mockUpdateAgentGroup.mockResolvedValue(updatedRoom);
    const onSaved = vi.fn();

    render(
      <AgentGroupCreateModal
        isOpen={true}
        agents={ALL_AGENTS}
        initialRoom={SAMPLE_ROOM}
        onClose={vi.fn()}
        onSaved={onSaved}
      />
    );

    expect(screen.getByLabelText('Room name')).toHaveValue('Release Council');
    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'Release Council v2' },
    });
    fireEvent.click(screen.getByLabelText(/Discovery Architect/i));
    fireEvent.click(screen.getByRole('button', { name: 'Save Room' }));

    await waitFor(() => {
      expect(mockUpdateAgentGroup).toHaveBeenCalledWith({
        groupId: SAMPLE_ROOM.id,
        name: 'Release Council v2',
        description: 'Multi-agent release readiness review',
        memberAgentIds: [AGENT_ORION.id, AGENT_SHIP_GUARD.id, AGENT_ARCHITECT.id],
        workspaceId: 'ws-1',
        replyMode: 'mentions',
      });
    });
    expect(onSaved).toHaveBeenCalledWith(updatedRoom);
  });

  it('renders messages, @mention badges, quick-insert chips, and routed agent targets', async () => {
    const initialMessages: AgentGroupMessage[] = [
      {
        id: 'm1',
        groupId: SAMPLE_ROOM.id,
        senderKind: 'agent',
        senderId: AGENT_ORION.id,
        senderName: 'Orion',
        body: 'Handing off check to @"Ship Guard" now.',
        mentionedAgentIds: [AGENT_SHIP_GUARD.id],
        audience: [AGENT_SHIP_GUARD.id],
        turnDepth: 1,
        createdAtUnixMs: 1_700_000_001_000,
      },
    ];
    mockLoadAgentGroupMessages.mockResolvedValue(initialMessages);

    const postedMessage: AgentGroupMessage = {
      id: 'm2',
      groupId: SAMPLE_ROOM.id,
      senderKind: 'builder',
      senderId: 'builder',
      senderName: 'Builder',
      body: '@Orion verify test coverage',
      mentionedAgentIds: [AGENT_ORION.id],
      audience: [AGENT_ORION.id],
      turnDepth: 0,
      createdAtUnixMs: 1_700_000_002_000,
    };
    mockPostAgentGroupMessage.mockResolvedValue({
      message: postedMessage,
      routedAgentIds: [AGENT_ORION.id],
    });

    render(<AgentGroupChatView room={SAMPLE_ROOM} agents={ALL_AGENTS} />);

    await waitFor(() => {
      expect(screen.getByText(/Handing off check to/)).toBeInTheDocument();
    });

    // Header shows member avatars & active audience pill
    expect(screen.getByLabelText('Room members')).toBeInTheDocument();
    expect(screen.getByTestId('group-audience-pill')).toHaveTextContent(
      'Audience: All 2 members'
    );
    expect(screen.getByText('@"Ship Guard"')).toBeInTheDocument();
    expect(screen.getByText('@Ship Guard')).toBeInTheDocument();

    // Quick-insert @Orion chip updates composer and live audience pill
    fireEvent.click(screen.getByRole('button', { name: '+@Orion' }));
    const composer = screen.getByLabelText('Message group room') as HTMLTextAreaElement;
    expect(composer.value).toBe('@Orion ');
    expect(screen.getByTestId('group-audience-pill')).toHaveTextContent('Audience: @Orion');

    fireEvent.change(composer, { target: { value: '@Orion verify test coverage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(mockPostAgentGroupMessage).toHaveBeenCalledWith({
        groupId: SAMPLE_ROOM.id,
        body: '@Orion verify test coverage',
        senderKind: 'builder',
        replyAudience: [],
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/verify test coverage/)).toBeInTheDocument();
    });
    expect(screen.getByText('@Orion', { selector: '.agent-group__route-chip' })).toBeInTheDocument();
    expect(screen.getByTestId('group-responding-bar')).toHaveTextContent('Responding: @Orion');
  });

  it('tracks live responding agents, appends kite:agent-group-updated messages, and surfaces errors', async () => {
    mockLoadAgentGroupMessages.mockResolvedValue([]);
    const postedMessage: AgentGroupMessage = {
      id: 'm10',
      groupId: SAMPLE_ROOM.id,
      senderKind: 'builder',
      senderId: 'builder',
      senderName: 'Builder',
      body: '@Orion review status',
      mentionedAgentIds: [AGENT_ORION.id],
      audience: [AGENT_ORION.id],
      turnDepth: 0,
      createdAtUnixMs: 1_700_000_005_000,
    };
    mockPostAgentGroupMessage.mockResolvedValue({
      message: postedMessage,
      routedAgentIds: [AGENT_ORION.id, AGENT_SHIP_GUARD.id],
    });

    render(<AgentGroupChatView room={SAMPLE_ROOM} agents={ALL_AGENTS} />);

    await waitFor(() => {
      expect(mockLoadAgentGroupMessages).toHaveBeenCalledWith(SAMPLE_ROOM.id);
    });

    const composer = screen.getByLabelText('Message group room');
    fireEvent.change(composer, { target: { value: '@Orion review status' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(screen.getByTestId('group-responding-bar')).toHaveTextContent(
        'Responding: @Orion, @Ship Guard'
      );
    });

    // Event for another room is ignored.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-group-updated', {
          detail: {
            groupId: 'other-room',
            activeAgentIds: [],
            error: 'Ignored error',
          },
        })
      );
    });
    expect(screen.getByTestId('group-responding-bar')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Live reply arrives for this room while Ship Guard is still active.
    const replyMessage: AgentGroupMessage = {
      id: 'm11',
      groupId: SAMPLE_ROOM.id,
      senderKind: 'agent',
      senderId: AGENT_ORION.id,
      senderName: 'Orion',
      body: 'Checks look green; handing off to @"Ship Guard".',
      mentionedAgentIds: [AGENT_SHIP_GUARD.id],
      audience: [AGENT_SHIP_GUARD.id],
      turnDepth: 1,
      createdAtUnixMs: 1_700_000_006_000,
    };
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-group-updated', {
          detail: {
            groupId: SAMPLE_ROOM.id,
            activeAgentIds: [AGENT_SHIP_GUARD.id],
            latestMessage: replyMessage,
          },
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/Checks look green/)).toBeInTheDocument();
    });
    expect(screen.getByTestId('group-responding-bar')).toHaveTextContent(
      'Responding: @Ship Guard'
    );

    // Duplicate event for the same message id does not duplicate the message node.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-group-updated', {
          detail: {
            groupId: SAMPLE_ROOM.id,
            activeAgentIds: [],
            latestMessage: replyMessage,
          },
        })
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId('group-responding-bar')).not.toBeInTheDocument();
    });
    expect(screen.getAllByText(/Checks look green/)).toHaveLength(1);

    // Error detail surfaces cleanly in alert banner.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-group-updated', {
          detail: {
            groupId: SAMPLE_ROOM.id,
            activeAgentIds: [],
            error: 'Agent turn timed out after 300s.',
          },
        })
      );
    });
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Agent turn timed out after 300s.');
    });
  });

  it('handles room deletion and surfaces IPC errors cleanly', async () => {
    mockLoadAgentGroupMessages.mockRejectedValue(new Error('Store offline'));
    mockDeleteAgentGroup.mockResolvedValue({ deleted: true, groupId: SAMPLE_ROOM.id });
    const onRoomDeleted = vi.fn();

    render(
      <AgentGroupChatView
        room={SAMPLE_ROOM}
        agents={ALL_AGENTS}
        onRoomDeleted={onRoomDeleted}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Store offline');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete room' }));
    await waitFor(() => {
      expect(mockDeleteAgentGroup).toHaveBeenCalledWith(SAMPLE_ROOM.id);
    });
    expect(onRoomDeleted).toHaveBeenCalledWith(SAMPLE_ROOM.id);
  });

  it('switches group chat and group create modal controls live between en and es', async () => {
    mockLoadAgentGroupMessages.mockResolvedValue([]);

    render(<AgentGroupChatView room={SAMPLE_ROOM} agents={ALL_AGENTS} />);

    expect(screen.getByTestId('group-audience-pill')).toHaveTextContent(
      'Audience: All 2 members'
    );
    expect(screen.getByRole('button', { name: 'Edit room' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByTestId('group-audience-pill')).toHaveTextContent(
      'Audiencia: Los 2 miembros'
    );
    expect(screen.getByRole('button', { name: 'Editar sala' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eliminar sala' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Editar sala' }));
    expect(screen.getByRole('dialog', { name: 'Editar sala grupal de agentes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar sala' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('dialog', { name: 'Edit Agent Group Room' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Room' })).toBeInTheDocument();
  });

  it('displays replyMode badge and stops active group cascade', async () => {
    mockLoadAgentGroupMessages.mockResolvedValue([]);
    mockStopAgentGroupCascade.mockResolvedValue({
      ok: true,
      groupId: SAMPLE_ROOM.id,
      stoppedThroughUnixMs: Date.now(),
    });

    const leadRoom = { ...SAMPLE_ROOM, replyMode: 'lead' as const };
    render(<AgentGroupChatView room={leadRoom} agents={ALL_AGENTS} />);

    expect(screen.getByTestId('group-reply-mode-badge')).toHaveTextContent('lead');
    fireEvent.click(screen.getByTestId('group-stop-cascade-btn'));

    await waitFor(() => {
      expect(mockStopAgentGroupCascade).toHaveBeenCalledWith(SAMPLE_ROOM.id);
      expect(screen.getByTestId('group-cascade-stopped-banner')).toBeInTheDocument();
    });
  });

  it('lets builder choose replyMode when creating a group room', async () => {
    mockCreateAgentGroup.mockResolvedValue({ ...SAMPLE_ROOM, replyMode: 'all' });

    render(
      <AgentGroupCreateModal
        isOpen={true}
        agents={ALL_AGENTS}
        workspaceId="ws-1"
        onClose={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: 'All Hands' } });
    const replyModeContainer = screen.getByTestId('group-reply-mode-select');
    fireEvent.click(replyModeContainer.querySelector('button') as HTMLButtonElement);
    fireEvent.click(await screen.findByText('All room members reply to builder messages'));
    fireEvent.click(screen.getByLabelText(/Orion/i));
    fireEvent.click(screen.getByLabelText(/Ship Guard/i));
    fireEvent.click(screen.getByRole('button', { name: 'Create Room' }));

    await waitFor(() => {
      expect(mockCreateAgentGroup).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'All Hands',
          replyMode: 'all',
        })
      );
    });
  });
});
