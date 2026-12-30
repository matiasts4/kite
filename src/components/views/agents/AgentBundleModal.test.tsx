import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AgentBundleModal } from './AgentBundleModal';
import { resetAppLocaleForTests } from '../../../lib/i18n';

const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

describe('AgentBundleModal 1-click file load & full bundle import', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_curated_agent_templates') {
        return { templates: [] };
      }
      if (cmd === 'import_agent_bundle') {
        return {
          imported: true,
          soulImported: true,
          importedRoutineCount: 2,
          agent: { id: 'ag-imported', name: 'Kite Hub Growth & Studio' },
        };
      }
      return {};
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('loads a .kite-agent.json file into the import textarea and imports it with soul/routines feedback', async () => {
    const onImported = vi.fn();
    render(
      <AgentBundleModal
        isOpen
        agentId="ag-current"
        agentName="Argos"
        onClose={() => {}}
        onImported={onImported}
      />,
    );

    const fileInput = screen.getByLabelText(/Load \.kite-agent\.json file/i) as HTMLInputElement;
    const bundlePayload = JSON.stringify({
      schema: 'kite-agent/v1',
      bundleVersion: 1,
      agent: { name: 'Kite Hub Growth & Studio', engine: 'antigravity', brief: 'Growth producer' },
      soul: '# Identity\nGrowth producer.',
      skills: [],
      routineTemplates: [{ name: 'Trending Repo Radar (Every 3h)', prompt: 'Scout repos' }],
    });
    const fakeFile = new File([bundlePayload], 'kite-hub-growth-studio.kite-agent.json', {
      type: 'application/json',
    });
    Object.defineProperty(fakeFile, 'text', {
      value: () => Promise.resolve(bundlePayload),
    });

    fireEvent.change(fileInput, { target: { files: [fakeFile] } });

    await waitFor(() => {
      const textarea = screen.getByLabelText(/Paste bundle JSON/i) as HTMLTextAreaElement;
      expect(textarea.value).toContain('Kite Hub Growth & Studio');
    });

    fireEvent.click(screen.getByRole('button', { name: /^Import Bundle$/i }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('import_agent_bundle', {
        request: { bundle: JSON.parse(bundlePayload) },
      });
    });

    await waitFor(() => {
      expect(onImported).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status').textContent).toMatch(/SOUL\.md/i);
      expect(screen.getByRole('status').textContent).toMatch(/2/);
    });
  });
});
