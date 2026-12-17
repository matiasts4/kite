import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getShared,
  resetExtensionSharedBusForTests,
} from '../../../lib/extensions/extensionSharedBus';
import { BrowserDomAnnotator, BrowserDomAnnotatorOverlay } from './BrowserDomAnnotator';
import {
  BROWSER_AGENT_HIGHLIGHT_EVENT,
  BROWSER_ANNOTATOR_MODE_KEY,
  BROWSER_INSERT_PROMPT_EVENT,
  setAgentInspectedBox,
  setPickedBrowserElement,
} from './browserDomAnnotatorStore';

describe('BrowserDomAnnotator', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
  });

  it('toggles Pick mode on extensionSharedBus and lets user pin or dispatch picked element', () => {
    const promptSpy = vi.fn();
    window.addEventListener(BROWSER_INSERT_PROMPT_EVENT, promptSpy);
    try {
      render(<BrowserDomAnnotator url="http://localhost:5173/dashboard" />);

      const pickToggle = screen.getByTestId('browser-annotator-pick-toggle');
      fireEvent.click(pickToggle);
      expect(pickToggle).toHaveAttribute('aria-pressed', 'true');
      expect(getShared(BROWSER_ANNOTATOR_MODE_KEY)).toBe('pick');

      act(() => {
        setPickedBrowserElement({
          selector: 'main > button.primary-save',
          tagName: 'button',
          domSnippet: '<button class="primary-save" onclick="evil()">Save</button>',
          xPct: 48,
          yPct: 62,
          widthPx: 140,
          heightPx: 32,
          url: 'http://localhost:5173/dashboard',
        });
      });

      const pickedCard = screen.getByTestId('browser-annotator-picked-card');
      expect(pickedCard).toHaveTextContent('main > button.primary-save');
      expect(pickedCard).toHaveTextContent('140×32');
      expect(pickedCard).not.toHaveTextContent('onclick');

      fireEvent.click(screen.getByTestId('browser-annotator-send-selector-btn'));
      expect(promptSpy).toHaveBeenCalledTimes(1);
      const sentEvt = promptSpy.mock.calls[0]?.[0] as CustomEvent<{
        text: string;
        source: string;
        submit: boolean;
      }>;
      expect(sentEvt.detail.source).toBe('browser-annotator');
      expect(sentEvt.detail.submit).toBe(true);
      expect(sentEvt.detail.text).toContain('main > button.primary-save');

      fireEvent.click(screen.getByTestId('browser-annotator-pin-picked-btn'));
      expect(screen.getByTestId('browser-annotator-pin-card-1')).toBeInTheDocument();
      expect(screen.getByTestId('browser-annotator-pin-1')).toBeInTheDocument();
    } finally {
      window.removeEventListener(BROWSER_INSERT_PROMPT_EVENT, promptSpy);
    }
  });

  it('drops numbered notes, updates intent/priority/text, and dispatches draft or submit', () => {
    const promptSpy = vi.fn();
    window.addEventListener(BROWSER_INSERT_PROMPT_EVENT, promptSpy);
    try {
      render(<BrowserDomAnnotator url="http://localhost:5173/settings" />);

      fireEvent.click(screen.getByTestId('browser-annotator-add-pin-btn'));
      fireEvent.click(screen.getByTestId('browser-annotator-add-pin-btn'));

      expect(screen.getByTestId('browser-annotator-pin-card-1')).toBeInTheDocument();
      expect(screen.getByTestId('browser-annotator-pin-card-2')).toBeInTheDocument();

      const noteInput1 = screen.getByTestId('browser-annotator-note-input-1');
      fireEvent.change(noteInput1, { target: { value: 'Fix sticky header overlap' } });

      const highBtns = screen.getAllByRole('button', { name: 'High' });
      fireEvent.click(highBtns[0]!);

      fireEvent.click(screen.getByTestId('browser-annotator-screenshot-toggle'));
      fireEvent.click(screen.getByTestId('browser-annotator-insert-draft-btn'));

      expect(promptSpy).toHaveBeenCalledTimes(1);
      const draftEvt = promptSpy.mock.calls[0]?.[0] as CustomEvent<{
        text: string;
        source: string;
        submit: boolean;
      }>;
      expect(draftEvt.detail.submit).toBe(false);
      expect(draftEvt.detail.text).toContain('Screenshot: attached');
      expect(draftEvt.detail.text).toContain('Fix sticky header overlap');
      expect(draftEvt.detail.text).toContain('[FIX · HIGH]');

      fireEvent.click(screen.getByTestId('browser-annotator-delete-pin-1'));
      expect(screen.queryByTestId('browser-annotator-pin-card-2')).not.toBeInTheDocument();
      expect(screen.getByTestId('browser-annotator-pin-card-1')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('browser-annotator-send-all-btn'));
      expect(promptSpy).toHaveBeenCalledTimes(2);
      const submitEvt = promptSpy.mock.calls[1]?.[0] as CustomEvent<{
        submit: boolean;
      }>;
      expect(submitEvt.detail.submit).toBe(true);
    } finally {
      window.removeEventListener(BROWSER_INSERT_PROMPT_EVENT, promptSpy);
    }
  });

  it('renders live agent inspected bounding box from shared bus and CustomEvent', () => {
    render(<BrowserDomAnnotatorOverlay showHud />);

    expect(screen.queryByTestId('browser-annotator-agent-box')).not.toBeInTheDocument();

    act(() => {
      setAgentInspectedBox({
        selector: 'form#login button[type="submit"]',
        label: 'Submit button',
        xPct: 30,
        yPct: 45,
        widthPct: 22,
        heightPct: 8,
        agentName: 'BrowserQA',
      });
    });

    const box = screen.getByTestId('browser-annotator-agent-box');
    expect(box).toHaveTextContent('BrowserQA · Submit button');
    expect(box).toHaveStyle({ left: '30%', top: '45%', width: '22%', height: '8%' });

    act(() => {
      window.dispatchEvent(
        new CustomEvent(BROWSER_AGENT_HIGHLIGHT_EVENT, {
          detail: {
            selector: '.pricing-card',
            label: 'Pricing card',
            xPct: 12,
            yPct: 20,
            widthPct: 34,
            heightPct: 40,
            agentName: 'Scout',
          },
        })
      );
    });

    expect(screen.getByTestId('browser-annotator-agent-box')).toHaveTextContent(
      'Scout · Pricing card'
    );
  });
});
