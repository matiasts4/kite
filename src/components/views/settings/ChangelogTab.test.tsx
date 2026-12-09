import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChangelogTab } from './ChangelogTab';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import * as changelogData from '../../../lib/changelogData';

describe('ChangelogTab', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('renders only the latest 2 versions initially, expands on click, and collapses back to 2', async () => {
    const user = userEvent.setup();
    const mockReleases: changelogData.ReleaseNote[] = Array.from({ length: 8 }, (_, idx) => ({
      version: `0.1.${100 - idx}`,
      tag: `v0.1.${100 - idx}`,
      date: 'Dec 2026',
      title: `Release ${100 - idx}`,
      isCurrent: idx === 0,
      items: [
        {
          kind: 'added',
          category: 'added',
          description: `Feature ${100 - idx}`,
          text: `Feature ${100 - idx}`,
        },
      ],
    }));

    vi.spyOn(changelogData, 'getReleases').mockReturnValue(mockReleases);

    render(
      <ChangelogTab
        updateInfo={null}
        updateChecked={false}
        isCheckingUpdate={false}
        currentVersion="0.1.100"
        onCheckUpdate={vi.fn()}
      />
    );

    // Initially only 2 versions are rendered
    expect(screen.getByLabelText('Kite Code 0.1.100')).toBeInTheDocument();
    expect(screen.getByLabelText('Kite Code 0.1.99')).toBeInTheDocument();
    expect(screen.queryByLabelText('Kite Code 0.1.98')).not.toBeInTheDocument();

    // Expand progressively (+5 -> 7 total)
    const showEarlierBtn = screen.getByRole('button', {
      name: /Show earlier versions \(6 remaining\)/i,
    });
    await user.click(showEarlierBtn);

    expect(screen.getByLabelText('Kite Code 0.1.98')).toBeInTheDocument();
    expect(screen.getByLabelText('Kite Code 0.1.94')).toBeInTheDocument();
    expect(screen.queryByLabelText('Kite Code 0.1.93')).not.toBeInTheDocument();

    // Collapse back to 2 versions
    const collapseBtn = screen.getByRole('button', { name: /Collapse history/i });
    await user.click(collapseBtn);

    expect(screen.getByLabelText('Kite Code 0.1.100')).toBeInTheDocument();
    expect(screen.getByLabelText('Kite Code 0.1.99')).toBeInTheDocument();
    expect(screen.queryByLabelText('Kite Code 0.1.98')).not.toBeInTheDocument();
  });
});
