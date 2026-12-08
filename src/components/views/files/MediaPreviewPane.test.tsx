import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MediaPreviewPane, formatByteSize, formatDuration } from './MediaPreviewPane';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

describe('MediaPreviewPane', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  it('formats byte sizes and media durations accurately', () => {
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KB');
    expect(formatByteSize(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatDuration(42)).toBe('0:42');
    expect(formatDuration(125)).toBe('2:05');
    expect(formatDuration(3665)).toBe('1:01:05');
  });

  it('renders native HTML5 video player, captures telemetry, and falls back on codec error', () => {
    const onTelemetry = vi.fn();
    const onOpenDefault = vi.fn();
    const onReveal = vi.fn();

    const { container } = render(
      <MediaPreviewPane
        name="demo.mp4"
        relativePath="recordings/demo.mp4"
        media={{
          kind: 'video',
          mime: 'video/mp4',
          src: 'http://kite-media.localhost/res-1%2Fent-1%2Fdemo.mp4',
          byteSize: 4 * 1024 * 1024,
        }}
        revealTitle="Reveal in File Explorer"
        onTelemetryChange={onTelemetry}
        onOpenInDefaultApp={onOpenDefault}
        onRevealInExplorer={onReveal}
      />
    );

    const video = container.querySelector('video') as HTMLVideoElement;
    expect(video).toBeTruthy();
    expect(video.getAttribute('src')).toBe('http://kite-media.localhost/res-1%2Fent-1%2Fdemo.mp4');
    expect(video.hasAttribute('controls')).toBe(true);

    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
    Object.defineProperty(video, 'duration', { configurable: true, value: 65 });
    fireEvent.loadedMetadata(video);

    expect(onTelemetry).toHaveBeenCalledWith({ width: 1920, height: 1080, duration: 65 });
    expect(screen.getByText('1920×1080')).toBeInTheDocument();
    expect(screen.getByText('1:05')).toBeInTheDocument();
    expect(screen.getByText('4.0 MB')).toBeInTheDocument();

    // Simulate unsupported codec error -> fallback card with actions
    fireEvent.error(video);
    expect(screen.getByTestId('files-media-fallback')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /open in default app/i }));
    expect(onOpenDefault).toHaveBeenCalledWith('recordings/demo.mp4');
    fireEvent.click(screen.getByRole('button', { name: /reveal in file explorer/i }));
    expect(onReveal).toHaveBeenCalledWith('recordings/demo.mp4');
  });

  it('renders native HTML5 audio player with duration metadata', () => {
    const onTelemetry = vi.fn();
    const { container } = render(
      <MediaPreviewPane
        name="voice.mp3"
        relativePath="audio/voice.mp3"
        media={{
          kind: 'audio',
          mime: 'audio/mpeg',
          src: 'http://kite-media.localhost/res-1%2Fent-2%2Fvoice.mp3',
          byteSize: 1_536_000,
        }}
        revealTitle="Reveal in File Explorer"
        onTelemetryChange={onTelemetry}
      />
    );

    expect(screen.getByTestId('files-audio-preview')).toBeInTheDocument();
    const audio = container.querySelector('audio') as HTMLAudioElement;
    expect(audio).toBeTruthy();
    expect(audio.hasAttribute('controls')).toBe(true);

    Object.defineProperty(audio, 'duration', { configurable: true, value: 184 });
    fireEvent.loadedMetadata(audio);

    expect(onTelemetry).toHaveBeenCalledWith({ duration: 184 });
    expect(screen.getByText('3:04')).toBeInTheDocument();
    expect(screen.getByText('MP3')).toBeInTheDocument();
  });

  it('renders image viewer with zoom, fit, checkerboard toggle, and resolution', () => {
    const onTelemetry = vi.fn();
    render(
      <MediaPreviewPane
        name="logo.png"
        relativePath="assets/logo.png"
        media={{
          kind: 'image',
          mime: 'image/png',
          src: 'http://kite-media.localhost/res-1%2Fent-3%2Flogo.png',
          byteSize: 20480,
        }}
        revealTitle="Reveal in File Explorer"
        onTelemetryChange={onTelemetry}
      />
    );

    const surface = screen.getByTestId('files-image-preview');
    const img = screen.getByRole('img', { name: 'logo.png' }) as HTMLImageElement;
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 1280 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 720 });
    fireEvent.load(img);

    expect(onTelemetry).toHaveBeenCalledWith({ width: 1280, height: 720 });
    expect(screen.getByText('1280×720 · 20.0 KB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actual size 100%' })).toHaveTextContent('Fit');

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByRole('button', { name: 'Actual size 100%' })).toHaveTextContent('125%');

    fireEvent.click(screen.getByRole('button', { name: 'Actual size 100%' }));
    expect(screen.getByRole('button', { name: 'Actual size 100%' })).toHaveTextContent('100%');

    fireEvent.click(screen.getByRole('button', { name: 'Fit image to pane' }));
    expect(screen.getByRole('button', { name: 'Actual size 100%' })).toHaveTextContent('Fit');

    expect(surface.className).not.toContain('files-media-surface--checker');
    fireEvent.click(screen.getByRole('button', { name: 'Toggle transparency grid' }));
    expect(surface.className).toContain('files-media-surface--checker');

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByRole('button', { name: 'Acercar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tamaño real 100%' })).toHaveTextContent('Ajustar');

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument();
  });
});
