import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearStageOverlays,
  getStageOverlaySnapshot,
} from '../context/stageOverlayStore';
import {
  collectVisibleInteractiveElements,
  guideUiElement,
  interactWithUiElement,
  isDestructiveControlLabel,
  resolveUiElementTarget,
} from './semanticResolver';

function mockRect(el: HTMLElement, x: number, y: number, width = 120, height = 32): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: x,
      top: y,
      right: x + width,
      bottom: y + height,
      width,
      height,
      x,
      y,
      toJSON: () => ({}),
    }),
  });
}

describe('In-App Semantic DOM/ARIA Resolver (S2)', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    clearStageOverlays();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    clearStageOverlays();
    container.remove();
  });

  it('collects visible controls in reading order and strictly excludes passwords, sensitive inputs, and Argos overlay nodes', () => {
    const saveBtn = document.createElement('button');
    saveBtn.textContent = 'Guardar cambios';
    saveBtn.setAttribute('data-testid', 'save-settings-btn');
    mockRect(saveBtn, 40, 20);

    const pwdInput = document.createElement('input');
    pwdInput.type = 'password';
    pwdInput.setAttribute('aria-label', 'Contraseña');
    pwdInput.value = 'super-secret-123';
    mockRect(pwdInput, 40, 70);

    const apiKeyInput = document.createElement('input');
    apiKeyInput.type = 'text';
    apiKeyInput.setAttribute('aria-label', 'Gemini API Key');
    apiKeyInput.value = 'AIzaFakeSecret';
    mockRect(apiKeyInput, 40, 120);

    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = 'Buscar hilos';
    searchInput.value = 'argos';
    mockRect(searchInput, 40, 170);

    const overlayDiv = document.createElement('div');
    overlayDiv.setAttribute('data-argos-overlay', 'true');
    const overlayBtn = document.createElement('button');
    overlayBtn.textContent = 'Confirmar';
    mockRect(overlayBtn, 10, 10);
    overlayDiv.appendChild(overlayBtn);

    container.append(searchInput, pwdInput, apiKeyInput, saveBtn, overlayDiv);

    const elements = collectVisibleInteractiveElements({ root: container });
    expect(elements).toHaveLength(2);
    expect(elements[0].ref).toBe('#1');
    expect(elements[0].label).toBe('Guardar cambios');
    expect(elements[1].ref).toBe('#2');
    expect(elements[1].label).toBe('Buscar hilos');
    expect(elements[1].valuePreview).toBe('argos');
  });

  it('resolves controls by #N ref, data-testid, semantic Spanish query, and ordinals', () => {
    const tab1 = document.createElement('button');
    tab1.setAttribute('role', 'tab');
    tab1.textContent = 'General';
    mockRect(tab1, 20, 20);

    const tab2 = document.createElement('button');
    tab2.setAttribute('role', 'tab');
    tab2.textContent = 'Audio';
    mockRect(tab2, 160, 20);

    const toggle = document.createElement('button');
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', 'Atenuación de audio');
    toggle.setAttribute('aria-checked', 'false');
    toggle.setAttribute('data-testid', 'ducking-switch');
    mockRect(toggle, 20, 80);

    container.append(tab1, tab2, toggle);

    const elements = collectVisibleInteractiveElements({ root: container });
    expect(resolveUiElementTarget('#2', elements).matched?.match.label).toBe('Audio');
    expect(resolveUiElementTarget('ducking-switch', elements).matched?.match.ref).toBe('#3');
    expect(resolveUiElementTarget('segunda pestaña', elements).matched?.match.label).toBe('Audio');
    expect(resolveUiElementTarget('toggle atenuacion audio', elements).matched?.match.ref).toBe('#3');
  });

  it('executes verified click and React-compatible fill without screenshots and flashes a highlight', () => {
    const onClick = vi.fn();
    const onInput = vi.fn();

    const btn = document.createElement('button');
    btn.textContent = 'Aplicar filtro';
    btn.addEventListener('click', onClick);
    mockRect(btn, 50, 50);

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Filtrar resultados';
    input.addEventListener('input', onInput);
    mockRect(input, 50, 110);

    container.append(btn, input);

    const clickRes = interactWithUiElement({ target: 'Aplicar filtro', action: 'click', root: container });
    expect(clickRes.ok).toBe(true);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(getStageOverlaySnapshot().annotations[0]?.style).toBe('highlight');

    const fillRes = interactWithUiElement({
      target: 'Filtrar resultados',
      action: 'fill',
      text: 'voice mode',
      root: container,
    });
    expect(fillRes.ok).toBe(true);
    expect(input.value).toBe('voice mode');
    expect(onInput).toHaveBeenCalledTimes(1);
  });

  it('blocks destructive controls until confirmed and opens an anchored confirmation overlay', () => {
    const onDelete = vi.fn();
    const deleteBtn = document.createElement('button');
    deleteBtn.textContent = 'Eliminar historial';
    deleteBtn.addEventListener('click', onDelete);
    mockRect(deleteBtn, 100, 120);
    container.appendChild(deleteBtn);

    expect(isDestructiveControlLabel('Eliminar historial')).toBe(true);

    const blocked = interactWithUiElement({
      target: 'Eliminar historial',
      action: 'click',
      root: container,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.requiresConfirmation).toBe(true);
    expect(blocked.error).toBe('confirmation_required');
    expect(onDelete).not.toHaveBeenCalled();
    expect(getStageOverlaySnapshot().annotations[0]?.style).toBe('confirm');

    const confirmed = interactWithUiElement({
      target: 'Eliminar historial',
      action: 'click',
      confirmed: true,
      root: container,
    });
    expect(confirmed.ok).toBe(true);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('highlights elements in Guide mode without clicking or mutating state', () => {
    const onClick = vi.fn();
    const btn = document.createElement('button');
    btn.textContent = 'Configurar micrófono';
    btn.addEventListener('click', onClick);
    mockRect(btn, 80, 140);
    container.appendChild(btn);

    const res = guideUiElement({
      target: 'Configurar micrófono',
      label: 'Aquí ajustas el micrófono',
      style: 'arrow',
      root: container,
    });
    expect(res.ok).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
    const snap = getStageOverlaySnapshot();
    expect(snap.annotations).toHaveLength(1);
    expect(snap.annotations[0].style).toBe('arrow');
    expect(snap.annotations[0].label).toBe('Aquí ajustas el micrófono');
  });
});
