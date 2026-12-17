import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  History,
  Layers,
  RefreshCw,
  Server,
  Shield,
  XCircle,
} from 'lucide-react';
import { isTauriEnvironment } from '../../../lib/ipc';
import {
  deriveHarnessHostMatrix,
  HARNESS_HOST_DISPLAY_NAMES,
  listHarnessBackups,
  migrateHarnessMemory,
  normalizeHarnessProfile,
  planHarness,
  preflightHarnessCutover,
  rollbackHarnessBackup,
  runHarnessDoctor,
  setHarnessProfile,
  syncHarness,
  type ApplyReport,
  type BackupManifest,
  type CutoverPreflight,
  type CutoverReport,
  type HarnessDoctorReport,
  type HarnessHostStatus,
  type HarnessMigrateOptionsInput,
  type HarnessOptionsInput,
  type HarnessPlan,
  type HarnessProfile,
  type PlanActionKind,
  type ProfileApplyReport,
  type RollbackReport,
} from '../../../lib/ipc/harness';
import { useMessages } from '../../../lib/i18n';
import { harnessSettingsMessages } from '../../../lib/i18n/messages/harnessSettings';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { HarnessBackupDrawer } from './HarnessBackupDrawer';
import {
  areSettingsSnapshotsEqual,
  bumpHarnessMutationEpoch,
  getHarnessHydrationCache,
  getHarnessMutationEpoch,
  loadHarnessHydrationSnapshot,
  setHarnessHydrationCache,
} from './settingsHydrationCache';
import './harness-settings.css';

const DEFAULT_WARNING_CAP_BYTES = 24 * 1024;

export interface HarnessSectionProps {
  cwd?: string | null;
  initialDoctor?: HarnessDoctorReport;
  initialPlan?: HarnessPlan;
  initialBackups?: BackupManifest[];
  initialCutoverPreflight?: CutoverPreflight | null;
  onRunDoctor?: (cwd?: string | null) => Promise<HarnessDoctorReport>;
  onPlanHarness?: (options?: HarnessOptionsInput) => Promise<HarnessPlan>;
  onSyncHarness?: (options?: HarnessOptionsInput) => Promise<ApplyReport>;
  onListBackups?: () => Promise<BackupManifest[]>;
  onRollbackBackup?: (backupId: string) => Promise<RollbackReport>;
  onSetProfile?: (profile: HarnessProfile, cwd?: string | null) => Promise<ProfileApplyReport>;
  onPreflightCutover?: (dbPath?: string | null) => Promise<CutoverPreflight>;
  onMigrateMemory?: (options?: HarnessMigrateOptionsInput) => Promise<CutoverReport>;
}

const ACTION_BADGE_CLASS: Record<PlanActionKind, string> = {
  create: 'harness-badge harness-badge--ok',
  update: 'harness-badge harness-badge--warn',
  disable: 'harness-badge harness-badge--fail',
  skip: 'harness-badge harness-badge--neutral',
};

const HOST_STATUS_BADGE_CLASS: Record<HarnessHostStatus, string> = {
  connected: 'harness-badge harness-badge--ok',
  needs_sync: 'harness-badge harness-badge--warn',
  split_brain: 'harness-badge harness-badge--fail',
  not_detected: 'harness-badge harness-badge--neutral',
};

function statusToneBadge(status: string): string {
  if (status === 'fail') return 'harness-badge harness-badge--fail';
  if (status === 'warn') return 'harness-badge harness-badge--warn';
  return 'harness-badge harness-badge--ok';
}

export const HarnessSection: React.FC<HarnessSectionProps> = ({
  cwd = null,
  initialDoctor,
  initialPlan,
  initialBackups,
  initialCutoverPreflight = null,
  onRunDoctor = runHarnessDoctor,
  onPlanHarness = planHarness,
  onSyncHarness = syncHarness,
  onListBackups = listHarnessBackups,
  onRollbackBackup = rollbackHarnessBackup,
  onSetProfile = setHarnessProfile,
  onPreflightCutover = preflightHarnessCutover,
  onMigrateMemory = migrateHarnessMemory,
}) => {
  const { t } = useMessages(harnessSettingsMessages);
  const hasInitialProps = Boolean(initialDoctor || initialPlan || initialBackups);
  const initialCached = hasInitialProps ? null : getHarnessHydrationCache(cwd);
  const [doctor, setDoctor] = useState<HarnessDoctorReport | null>(
    () => initialDoctor ?? initialCached?.doctor ?? null
  );
  const [plan, setPlan] = useState<HarnessPlan | null>(
    () => initialPlan ?? initialCached?.plan ?? null
  );
  const [backups, setBackups] = useState<BackupManifest[]>(
    () => initialBackups ?? initialCached?.backups ?? []
  );
  const [profile, setProfile] = useState<HarnessProfile>(() =>
    normalizeHarnessProfile(initialPlan?.profile ?? initialCached?.profile ?? 'balanced')
  );
  const [includeGuardrails, setIncludeGuardrails] = useState<boolean>(
    () => initialCached?.includeGuardrails ?? false
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [planning, setPlanning] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [savingProfile, setSavingProfile] = useState<boolean>(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [showDoctorChecks, setShowDoctorChecks] = useState<boolean>(false);
  const [showPlanPreview, setShowPlanPreview] = useState<boolean>(false);
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [cutoverPreflight, setCutoverPreflight] = useState<CutoverPreflight | null>(
    initialCutoverPreflight
  );
  const [preflightingCutover, setPreflightingCutover] = useState<boolean>(false);
  const [migratingCutover, setMigratingCutover] = useState<boolean>(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const mutationEpochRef = useRef(0);
  const doctorRef = useRef(doctor);
  doctorRef.current = doctor;
  const planRef = useRef(plan);
  planRef.current = plan;
  const backupsRef = useRef(backups);
  backupsRef.current = backups;

  const persistCache = useCallback(
    (patch: {
      doctor?: HarnessDoctorReport | null;
      plan?: HarnessPlan | null;
      backups?: BackupManifest[];
      profile?: HarnessProfile;
      includeGuardrails?: boolean;
    }) => {
      if (hasInitialProps) return;
      setHarnessHydrationCache({
        cwd,
        doctor: patch.doctor !== undefined ? patch.doctor : doctorRef.current,
        plan: patch.plan !== undefined ? patch.plan : planRef.current,
        backups: patch.backups !== undefined ? patch.backups : backupsRef.current,
        profile: patch.profile ?? profile,
        includeGuardrails: patch.includeGuardrails ?? includeGuardrails,
      });
    },
    [cwd, hasInitialProps, includeGuardrails, profile]
  );

  const refreshState = useCallback(
    async (
      nextProfile: HarnessProfile,
      nextGuardrails: boolean,
      options?: { silent?: boolean }
    ) => {
      if (!isTauriEnvironment()) return;
      const silent = Boolean(options?.silent);
      const startEpoch = mutationEpochRef.current;
      const startCacheEpoch = getHarnessMutationEpoch();
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const { snapshot } = await loadHarnessHydrationSnapshot({
          cwd,
          profile: nextProfile,
          includeGuardrails: nextGuardrails,
          force: true,
          fetchDoctor: onRunDoctor,
          fetchPlan: onPlanHarness,
          fetchBackups: onListBackups,
        });
        if (
          startEpoch !== mutationEpochRef.current ||
          startCacheEpoch !== getHarnessMutationEpoch()
        ) {
          return;
        }
        if (!areSettingsSnapshotsEqual(doctorRef.current, snapshot.doctor)) {
          setDoctor(snapshot.doctor);
        }
        if (!areSettingsSnapshotsEqual(planRef.current, snapshot.plan)) {
          setPlan(snapshot.plan);
        }
        if (!areSettingsSnapshotsEqual(backupsRef.current, snapshot.backups)) {
          setBackups(snapshot.backups);
        }
      } catch (err) {
        console.warn('[HarnessSection] Failed to refresh harness status:', err);
        if (!silent) {
          setError(t('doctorLoadError'));
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [cwd, onListBackups, onPlanHarness, onRunDoctor, t]
  );

  useEffect(() => {
    if (hasInitialProps || !isTauriEnvironment()) return;
    const isWarm = Boolean(initialCached?.doctor || initialCached?.plan);
    void refreshState(profile, includeGuardrails, { silent: isWarm });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const profileOptions = useMemo<Array<{ id: HarnessProfile; label: string }>>(
    () => [
      { id: 'economic', label: t('profileEconomic') },
      { id: 'balanced', label: t('profileBalanced') },
      { id: 'deep_audit', label: t('profileDeepAudit') },
    ],
    [t]
  );

  const hostRows = useMemo(() => deriveHarnessHostMatrix(doctor, plan), [doctor, plan]);
  const detectedCount = useMemo(
    () => hostRows.filter((row) => row.detected).length,
    [hostRows]
  );

  const doctorState = useMemo<'ok' | 'warn' | 'fail'>(() => {
    if (!doctor) return 'ok';
    if (!doctor.ok || doctor.checks.some((c) => c.status === 'fail')) return 'fail';
    if (doctor.checks.some((c) => c.status === 'warn')) return 'warn';
    return 'ok';
  }, [doctor]);

  const statusLabels: Record<HarnessHostStatus, string> = {
    connected: t('statusConnected'),
    needs_sync: t('statusNeedsSync'),
    split_brain: t('statusSplitBrain'),
    not_detected: t('statusNotDetected'),
  };

  const actionLabels: Record<PlanActionKind, string> = {
    create: t('planActionCreate'),
    update: t('planActionUpdate'),
    disable: t('planActionDisable'),
    skip: t('planActionSkip'),
  };

  const handleProfileChange = async (nextProfile: HarnessProfile) => {
    if (savingProfile || nextProfile === profile) return;
    mutationEpochRef.current += 1;
    bumpHarnessMutationEpoch();
    setSavingProfile(true);
    setError(null);
    setNotice(null);
    try {
      const res = await onSetProfile(nextProfile, cwd);
      const resolved = normalizeHarnessProfile(res?.profile ?? nextProfile);
      setProfile(resolved);
      const label = profileOptions.find((opt) => opt.id === resolved)?.label ?? resolved;
      setNotice(t('profileUpdatedNotice', { profile: label }));
      const nextPlan = await onPlanHarness({
        profile: resolved,
        includePermissionGuardrails: includeGuardrails,
      });
      setPlan(nextPlan);
      persistCache({ profile: resolved, plan: nextPlan });
    } catch (err) {
      console.warn('[HarnessSection] Failed to update harness profile:', err);
      setError(t('profileUpdateError'));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleToggleGuardrails = async () => {
    mutationEpochRef.current += 1;
    bumpHarnessMutationEpoch();
    const nextValue = !includeGuardrails;
    setIncludeGuardrails(nextValue);
    persistCache({ includeGuardrails: nextValue });
    if (!showPlanPreview) return;
    setPlanning(true);
    setError(null);
    try {
      const nextPlan = await onPlanHarness({ profile, includePermissionGuardrails: nextValue });
      setPlan(nextPlan);
      persistCache({ plan: nextPlan, includeGuardrails: nextValue });
    } catch (err) {
      console.warn('[HarnessSection] Failed to refresh plan after guardrails toggle:', err);
      setError(t('planError'));
    } finally {
      setPlanning(false);
    }
  };

  const handlePreviewPlan = async () => {
    if (showPlanPreview) {
      setShowPlanPreview(false);
      return;
    }
    setPlanning(true);
    setError(null);
    try {
      setPlan(await onPlanHarness({ profile, includePermissionGuardrails: includeGuardrails }));
      setShowPlanPreview(true);
    } catch (err) {
      console.warn('[HarnessSection] Failed to compute harness plan:', err);
      setError(t('planError'));
    } finally {
      setPlanning(false);
    }
  };

  const handleSyncAll = async () => {
    if (syncing) return;
    mutationEpochRef.current += 1;
    bumpHarnessMutationEpoch();
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const report = await onSyncHarness({ profile, includePermissionGuardrails: includeGuardrails });
      setPlan(report.plan);
      setNotice(
        report.appliedCount > 0 && report.backupId
          ? t('syncSuccessNotice', { applied: report.appliedCount, backupId: report.backupId })
          : t('syncNoChangesNotice')
      );
      const [doctorRes, backupsRes] = await Promise.all([onRunDoctor(cwd), onListBackups()]);
      setDoctor(doctorRes);
      setBackups(backupsRes);
      persistCache({ doctor: doctorRes, plan: report.plan, backups: backupsRes });
    } catch (err) {
      console.warn('[HarnessSection] Failed to sync hosts:', err);
      setError(t('syncError'));
    } finally {
      setSyncing(false);
    }
  };

  const handleOpenBackups = async () => {
    setDrawerError(null);
    setDrawerOpen(true);
    if (!isTauriEnvironment() && initialBackups) return;
    try {
      setBackups(await onListBackups());
    } catch (err) {
      console.warn('[HarnessSection] Failed to list harness backups:', err);
      setDrawerError(t('doctorLoadError'));
    }
  };

  const handleRollback = async (backupId: string) => {
    mutationEpochRef.current += 1;
    bumpHarnessMutationEpoch();
    setRollingBackId(backupId);
    setDrawerError(null);
    setError(null);
    setNotice(null);
    try {
      const report = await onRollbackBackup(backupId);
      setNotice(
        t('drawerRollbackSuccessNotice', {
          backupId: report.backupId,
          restored: report.restoredFiles.length,
          removed: report.removedFiles.length,
        })
      );
      const [doctorRes, planRes, backupsRes] = await Promise.all([
        onRunDoctor(cwd),
        onPlanHarness({ profile, includePermissionGuardrails: includeGuardrails }),
        onListBackups(),
      ]);
      setDoctor(doctorRes);
      setPlan(planRes);
      setBackups(backupsRes);
      persistCache({ doctor: doctorRes, plan: planRes, backups: backupsRes });
      setDrawerOpen(false);
    } catch (err) {
      console.warn('[HarnessSection] Failed to roll back harness backup:', err);
      setDrawerError(t('drawerRollbackError'));
    } finally {
      setRollingBackId(null);
    }
  };

  const handlePreviewCutover = async () => {
    if (preflightingCutover) return;
    setPreflightingCutover(true);
    setError(null);
    setNotice(null);
    try {
      setCutoverPreflight(await onPreflightCutover());
    } catch (err) {
      console.warn('[HarnessSection] Failed to preflight external memory cutover:', err);
      setError(t('cutoverPreflightError'));
    } finally {
      setPreflightingCutover(false);
    }
  };

  const handleExecuteCutover = async () => {
    if (migratingCutover || !cutoverPreflight) return;
    setMigratingCutover(true);
    setError(null);
    setNotice(null);
    try {
      const report = await onMigrateMemory({
        profile,
        includePermissionGuardrails: includeGuardrails,
        replaceExternalMemory: true,
        dbPath: cutoverPreflight.dbPath ?? undefined,
      });
      setNotice(
        t('cutoverSuccessNotice', {
          observations: report.importedObservations,
          projects: report.importedProjects.length,
          backupId: report.backupId ?? '—',
        })
      );
      setPlan(report.applyReport.plan);
      setCutoverPreflight(null);
      const [doctorRes, backupsRes] = await Promise.all([onRunDoctor(cwd), onListBackups()]);
      setDoctor(doctorRes);
      setBackups(backupsRes);
    } catch (err) {
      console.warn('[HarnessSection] Failed to execute external memory cutover:', err);
      setError(t('cutoverExecuteError'));
    } finally {
      setMigratingCutover(false);
    }
  };

  const cutoverQueuedActions = cutoverPreflight
    ? cutoverPreflight.harnessPlan.createCount +
      cutoverPreflight.harnessPlan.updateCount +
      cutoverPreflight.harnessPlan.disableCount
    : 0;
  const canExecuteCutover = Boolean(
    cutoverPreflight && (cutoverPreflight.dbExists || cutoverQueuedActions > 0)
  );
  const cutoverStats = cutoverPreflight
    ? [
        { label: t('cutoverStatProjects'), value: cutoverPreflight.discoveredProjects.length },
        { label: t('cutoverStatObservations'), value: cutoverPreflight.observationCount },
        { label: t('cutoverStatSessions'), value: cutoverPreflight.sessionCount },
        { label: t('cutoverStatRelations'), value: cutoverPreflight.relationCount },
      ]
    : [];

  return (
    <section
      className="settings-group"
      aria-labelledby="settings-harness-title"
      data-testid="harness-settings-section"
    >
      <h2 id="settings-harness-title" className="settings-group__title">
        {t('sectionTitle')}
      </h2>

      <div className="ui-card">
        <div className="ui-card__row settings-row settings-row--stacked harness-section__body">
          <div className="harness-intro">
            <p className="harness-intro__desc">{t('sectionDesc')}</p>
            <button
              type="button"
              className="chrome-button harness-btn harness-btn--sm"
              data-testid="harness-refresh-btn"
              disabled={loading || syncing}
              onClick={() => void refreshState(profile, includeGuardrails)}
            >
              <RefreshCw
                size={12}
                className={loading ? 'harness-icon-spin' : undefined}
                aria-hidden="true"
              />
              <span>{loading ? t('refreshingButton') : t('refreshButton')}</span>
            </button>
          </div>

          {error ? (
            <div className="browser-settings__banner browser-settings__banner--error" role="alert">
              <span>{error}</span>
              <button type="button" className="ghost-button" onClick={() => setError(null)}>
                {t('dismissButton')}
              </button>
            </div>
          ) : null}

          {notice ? (
            <div className="browser-settings__banner" role="status" data-testid="harness-settings-notice">
              <span>{notice}</span>
              <button type="button" className="ghost-button" onClick={() => setNotice(null)}>
                {t('closeButton')}
              </button>
            </div>
          ) : null}

          {/* Doctor Summary */}
          <div data-testid="harness-doctor-summary" className="harness-doctor">
            <div className="harness-doctor__header">
              <div className="harness-doctor__meta">
                {doctorState === 'fail' ? (
                  <XCircle size={14} className="harness-doctor__icon--fail" aria-hidden="true" />
                ) : doctorState === 'warn' ? (
                  <AlertTriangle size={14} className="harness-doctor__icon--warn" aria-hidden="true" />
                ) : (
                  <CheckCircle2 size={14} className="harness-doctor__icon--ok" aria-hidden="true" />
                )}
                <span className="harness-doctor__title">{t('doctorSummaryTitle')}</span>
                <span className={statusToneBadge(doctorState)}>
                  {doctorState === 'fail'
                    ? t('doctorFailBadge')
                    : doctorState === 'warn'
                    ? t('doctorWarnBadge')
                    : t('doctorHealthyBadge')}
                </span>
                <span className="harness-doctor__count">
                  {loading ? t('doctorLoading') : t('doctorDetectedHostsCount', { count: detectedCount })}
                </span>
              </div>

              {(doctor?.checks.length ?? 0) > 0 ? (
                <button
                  type="button"
                  className="harness-link-btn"
                  data-testid="harness-doctor-checks-toggle"
                  onClick={() => setShowDoctorChecks((prev) => !prev)}
                >
                  {showDoctorChecks ? (
                    <ChevronDown size={13} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={13} aria-hidden="true" />
                  )}
                  <span>
                    {showDoctorChecks
                      ? t('doctorChecksToggleHide')
                      : t('doctorChecksToggleShow', { count: doctor?.checks.length ?? 0 })}
                  </span>
                </button>
              ) : null}
            </div>

            {showDoctorChecks && (doctor?.checks.length ?? 0) > 0 ? (
              <ul className="harness-doctor__checks">
                {doctor?.checks.map((check) => (
                  <li key={check.name} className="harness-doctor__check-row">
                    <div className="harness-doctor__check-left">
                      <span className={statusToneBadge(check.status)}>{check.status.toUpperCase()}</span>
                      <code className="harness-doctor__check-name">{check.name}</code>
                    </div>
                    <span className="harness-doctor__check-detail">{check.detail}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {/* Section 1 — 8-Host Connected Matrix */}
          <div className="harness-subsection">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <Server size={13} aria-hidden="true" />
                <span>{t('hostMatrixTitle')}</span>
              </h3>
              <p>{t('hostMatrixDesc')}</p>
            </div>

            <div data-testid="harness-host-matrix" className="harness-host-matrix">
              {hostRows.map((row) => {
                const capBytes = row.budget?.warningThresholdBytes ?? DEFAULT_WARNING_CAP_BYTES;
                const totalBytes = row.budget?.totalBytes ?? 0;
                const pct = capBytes > 0 ? Math.min(100, Math.round((totalBytes / capBytes) * 100)) : 0;
                const barToneClass = row.budget?.overBudget
                  ? 'harness-host-card__meter-fill--over'
                  : row.budget?.warning
                  ? 'harness-host-card__meter-fill--warn'
                  : 'harness-host-card__meter-fill--ok';
                const budgetStateClass = row.budget?.overBudget
                  ? 'harness-host-card__budget-state harness-host-card__budget-state--over'
                  : row.budget?.warning
                  ? 'harness-host-card__budget-state harness-host-card__budget-state--warn'
                  : 'harness-host-card__budget-state';

                return (
                  <div
                    key={row.host}
                    data-testid={`harness-host-card-${row.host}`}
                    className="harness-host-card"
                  >
                    <div className="harness-host-card__header">
                      <span className="harness-host-card__name">{row.displayName}</span>
                      <span
                        data-testid={`harness-host-status-${row.host}`}
                        className={HOST_STATUS_BADGE_CLASS[row.status]}
                      >
                        {statusLabels[row.status]}
                      </span>
                    </div>

                    <div className="harness-host-card__meta">
                      <span className="harness-host-card__mcp">
                        <Layers size={11} aria-hidden="true" />
                        <span>{row.mcpWired ? t('mcpWiredLabel') : t('mcpMissingLabel')}</span>
                      </span>
                      <span className={budgetStateClass}>
                        {!row.budget
                          ? t('ruleBudgetNoData')
                          : row.budget.overBudget
                          ? t('ruleBudgetOver')
                          : row.budget.warning
                          ? t('ruleBudgetWarning')
                          : t('ruleBudgetHealthy')}
                      </span>
                    </div>

                    <div className="harness-host-card__meter">
                      <div className="harness-host-card__meter-head">
                        <span>{t('ruleBudgetLabel')}</span>
                        <span data-testid={`harness-host-budget-${row.host}`}>
                          {row.budget
                            ? t('ruleBudgetSummary', {
                                kb: (row.budget.totalBytes / 1024).toFixed(1),
                                capKb: Math.round(capBytes / 1024),
                                tokens: row.budget.estimatedTokens,
                              })
                            : '0.0 KB / 24 KB'}
                        </span>
                      </div>
                      <div
                        className="harness-host-card__meter-track"
                        role="progressbar"
                        aria-label={`${row.displayName} ${t('ruleBudgetLabel')}`}
                        aria-valuemin={0}
                        aria-valuemax={capBytes}
                        aria-valuenow={totalBytes}
                      >
                        <div
                          className={`harness-host-card__meter-fill ${barToneClass}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Section 2 — Environment Profile, Guardrails & Actions */}
          <div className="harness-subsection">
            <div className="harness-inline-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('profileTitle')}</h3>
                <p>{t('profileDesc')}</p>
              </div>
              <fieldset aria-label={t('profileTitle')} className="ui-segmented" data-testid="harness-profile-selector">
                {profileOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={profile === opt.id}
                    className="ui-segmented__item"
                    data-testid={`harness-profile-${opt.id}`}
                    disabled={savingProfile || syncing}
                    onClick={() => void handleProfileChange(opt.id)}
                  >
                    {profile === opt.id && <SegmentedIndicator group="settings-harness-profile" />}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </fieldset>
            </div>

            <div className="harness-inline-row harness-inline-row--divided harness-inline-row--switch">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">
                  <Shield size={13} aria-hidden="true" />
                  <span>{t('guardrailsTitle')}</span>
                </h3>
                <p>{t('guardrailsDesc')}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={includeGuardrails}
                aria-label={t('guardrailsTitle')}
                className="ui-switch"
                data-testid="harness-guardrails-switch"
                disabled={syncing || planning}
                onClick={() => void handleToggleGuardrails()}
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>

            <div className="harness-subsection">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('actionsTitle')}</h3>
                <p>{t('actionsDesc')}</p>
              </div>

              <div className="harness-actions-row">
                <button
                  type="button"
                  className="secondary-button harness-btn"
                  data-testid="harness-preview-plan-btn"
                  disabled={planning || syncing}
                  onClick={() => void handlePreviewPlan()}
                >
                  <Eye size={13} aria-hidden="true" />
                  <span>
                    {planning ? t('previewingPlanButton') : showPlanPreview ? t('hidePlanButton') : t('previewPlanButton')}
                  </span>
                </button>
                <button
                  type="button"
                  className="primary-button harness-btn"
                  data-testid="harness-sync-all-btn"
                  disabled={syncing || planning}
                  onClick={() => void handleSyncAll()}
                >
                  <RefreshCw
                    size={13}
                    className={syncing ? 'harness-icon-spin' : undefined}
                    aria-hidden="true"
                  />
                  <span>{syncing ? t('syncingAllButton') : t('syncAllButton')}</span>
                </button>
                <button
                  type="button"
                  className="chrome-button harness-btn"
                  data-testid="harness-backups-btn"
                  onClick={() => void handleOpenBackups()}
                >
                  <History size={13} aria-hidden="true" />
                  <span>
                    {backups.length > 0 ? t('backupsCountButton', { count: backups.length }) : t('backupsButton')}
                  </span>
                </button>
              </div>

              {showPlanPreview && plan ? (
                <div data-testid="harness-plan-preview" className="harness-plan-preview">
                  <div className="harness-plan-preview__header">
                    <span className="harness-plan-preview__title">{t('planPreviewTitle')}</span>
                    <span className="harness-plan-preview__summary">
                      {t('planPreviewSummary', {
                        create: plan.createCount,
                        update: plan.updateCount,
                        disable: plan.disableCount,
                        skip: plan.skipCount,
                      })}
                    </span>
                  </div>
                  {plan.warnings.map((warning) => (
                    <p key={warning} className="harness-plan-preview__warning">
                      {warning}
                    </p>
                  ))}
                  {plan.actions.length === 0 ? (
                    <p className="harness-plan-preview__empty">{t('planPreviewNoChanges')}</p>
                  ) : (
                    <div className="harness-plan-preview__list">
                      {plan.actions.map((action, index) => {
                        const key = `${action.host}-${action.component}-${action.path}-${index}`;
                        const diffOpen = Boolean(expandedDiffs[key]);
                        return (
                          <div key={key} className="harness-plan-row">
                            <div className="harness-plan-row__top">
                              <div className="harness-plan-row__meta">
                                <span className={ACTION_BADGE_CLASS[action.kind]}>{actionLabels[action.kind]}</span>
                                <span className="harness-plan-row__host">
                                  {HARNESS_HOST_DISPLAY_NAMES[action.host] ?? action.host}
                                </span>
                                <code className="harness-plan-row__path" title={action.path}>
                                  {action.path}
                                </code>
                              </div>
                              {action.diffPreview ? (
                                <button
                                  type="button"
                                  className="chrome-button harness-btn harness-btn--sm"
                                  onClick={() => setExpandedDiffs((prev) => ({ ...prev, [key]: !prev[key] }))}
                                >
                                  {diffOpen ? t('planPreviewDiffHide') : t('planPreviewDiffShow')}
                                </button>
                              ) : null}
                            </div>
                            <p className="harness-plan-row__summary">{action.summary}</p>
                            {diffOpen && action.diffPreview ? (
                              <pre className="harness-plan-row__diff">{action.diffPreview}</pre>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>

          {/* Section 3 — External Memory Cutover Card */}
          <div data-testid="harness-cutover-card" className="harness-subsection">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <Database size={13} aria-hidden="true" />
                <span>{t('cutoverTitle')}</span>
              </h3>
              <p>{t('cutoverDesc')}</p>
            </div>

            <div className="harness-cutover-panel">
              <p className="harness-cutover-panel__note">{t('cutoverBackupNote')}</p>

              <div className="harness-actions-row">
                <button
                  type="button"
                  className="secondary-button harness-btn"
                  data-testid="harness-cutover-preview-btn"
                  disabled={preflightingCutover || migratingCutover}
                  onClick={() => void handlePreviewCutover()}
                >
                  <Eye size={13} aria-hidden="true" />
                  <span>{preflightingCutover ? t('cutoverPreviewingButton') : t('cutoverPreviewButton')}</span>
                </button>
                {canExecuteCutover ? (
                  <button
                    type="button"
                    className="primary-button harness-btn"
                    data-testid="harness-cutover-execute-btn"
                    disabled={migratingCutover || preflightingCutover}
                    onClick={() => void handleExecuteCutover()}
                  >
                    <ArrowRightLeft size={13} aria-hidden="true" />
                    <span>{migratingCutover ? t('cutoverExecutingButton') : t('cutoverExecuteButton')}</span>
                  </button>
                ) : null}
              </div>

              {cutoverPreflight ? (
                <div data-testid="harness-cutover-preflight-summary" className="harness-cutover-preflight">
                  <div className="harness-cutover-preflight__header">
                    <span className="harness-cutover-preflight__title">
                      {cutoverPreflight.dbExists ? t('cutoverDbFoundTitle') : t('cutoverDbMissingTitle')}
                    </span>
                    {cutoverPreflight.dbPath ? (
                      <code className="harness-cutover-preflight__path">{cutoverPreflight.dbPath}</code>
                    ) : null}
                  </div>

                  {cutoverPreflight.dbExists ? (
                    <div className="harness-cutover-stats">
                      {cutoverStats.map((stat) => (
                        <div key={stat.label} className="harness-cutover-stat">
                          <div className="harness-cutover-stat__label">{stat.label}</div>
                          <div className="harness-cutover-stat__value">{stat.value}</div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="harness-cutover-panel__note">{t('cutoverDbMissingDesc')}</p>
                  )}

                  {cutoverQueuedActions > 0 ? (
                    <p className="harness-cutover-panel__note">
                      {t('cutoverPlannedHostActions', { count: cutoverQueuedActions })}
                    </p>
                  ) : null}
                  {cutoverPreflight.warnings.map((warning) => (
                    <p key={warning} className="harness-plan-preview__warning">
                      {warning}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <HarnessBackupDrawer
        open={drawerOpen}
        backups={backups}
        rollingBackId={rollingBackId}
        errorMessage={drawerError}
        onClose={() => setDrawerOpen(false)}
        onRollback={handleRollback}
      />
    </section>
  );
};
