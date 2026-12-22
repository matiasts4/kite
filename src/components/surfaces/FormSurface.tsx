import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Send } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import type {
  FormField,
  FormFieldOption,
  FormSpec,
  SurfaceSnapshot,
} from '../../lib/surfaces/types';
import { SurfaceCardFrame, type SurfaceSendState } from './SurfaceCardFrame';
import type { InteractiveSurfaceProps } from './TableSurface';
import './surfaces-panels.css';

const CUSTOM_SENTINEL = '__kite_custom__';

function normalizeOptions(raw?: Array<string | FormFieldOption>): FormFieldOption[] {
  if (!raw) return [];
  return raw.map((opt) =>
    typeof opt === 'string' ? { value: opt, label: opt } : opt
  );
}

function buildInitialValues(spec: FormSpec): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(spec.values ?? {}) };
  for (const field of spec.fields) {
    if (out[field.name] !== undefined) continue;
    if (field.defaultValue !== undefined) {
      out[field.name] = field.defaultValue;
    } else if (field.type === 'checkbox') {
      out[field.name] = false;
    } else if (field.type === 'multiselect') {
      out[field.name] = [];
    } else if (field.type === 'slider') {
      out[field.name] = field.min ?? 0;
    } else {
      out[field.name] = '';
    }
  }
  return out;
}

function formatReceiptValue(val: unknown): string {
  if (Array.isArray(val)) return val.length > 0 ? val.join(', ') : '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (val == null || val === '') return '—';
  return String(val);
}

export const FormSurface: React.FC<InteractiveSurfaceProps<'form'>> = ({
  snapshot,
  workspacePath,
  pinned,
  expanded,
  presentation,
  onTogglePin,
  onToggleExpand,
  onSnapshotUpdated,
}) => {
  const { t } = useMessages(surfacesMessages);
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    buildInitialValues(snapshot.spec)
  );
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const [customEnabled, setCustomEnabled] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState<boolean>(Boolean(snapshot.spec.submitted));
  const [sendState, setSendState] = useState<SurfaceSendState>({ status: 'idle' });

  useEffect(() => {
    setValues(buildInitialValues(snapshot.spec));
    setCustomDrafts({});
    setCustomEnabled({});
    setErrors({});
    setSubmitted(Boolean(snapshot.spec.submitted));
    setSendState({ status: 'idle' });
  }, [snapshot.id, snapshot.version, snapshot.spec]);

  const setFieldValue = (name: string, nextVal: unknown) => {
    setValues((prev) => ({ ...prev, [name]: nextVal }));
    setErrors((prev) => {
      if (!prev[name]) return prev;
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
  };

  const validateAll = (): Record<string, string> => {
    const nextErrors: Record<string, string> = {};
    for (const field of snapshot.spec.fields) {
      const val = values[field.name];
      if (field.required) {
        const empty =
          val === undefined ||
          val === null ||
          (typeof val === 'string' && val.trim() === '') ||
          (Array.isArray(val) && val.length === 0) ||
          (field.type === 'checkbox' && val !== true);
        if (empty) {
          nextErrors[field.name] = t('formRequired');
          continue;
        }
      }
      if ((field.type === 'number' || field.type === 'slider') && val !== '' && val != null) {
        const num = typeof val === 'number' ? val : Number(val);
        if (!Number.isFinite(num)) {
          nextErrors[field.name] = 'Must be a valid number';
          continue;
        }
        if (typeof field.min === 'number' && num < field.min) {
          nextErrors[field.name] = `Must be at least ${field.min}`;
          continue;
        }
        if (typeof field.max === 'number' && num > field.max) {
          nextErrors[field.name] = `Must be at most ${field.max}`;
          continue;
        }
      }
    }
    return nextErrors;
  };

  const handleSubmit = async (ev?: React.FormEvent) => {
    ev?.preventDefault();
    if (submitted || sendState.status === 'sending') return;

    const validationErrors = validateAll();
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }

    setSendState({ status: 'sending' });
    const summary = snapshot.spec.fields.map(
      (f) => `${f.label}: ${formatReceiptValue(values[f.name])}`
    );
    const nextSpec: FormSpec = {
      ...snapshot.spec,
      values,
      submitted: true,
    };

    try {
      const res = await submitSurfaceEvent(
        {
          threadId: snapshot.threadId,
          id: snapshot.id,
          baseVersion: snapshot.version,
          kind: 'form_submit',
          spec: nextSpec,
          changes: [{ op: 'submit', values }],
          summary,
        },
        'form'
      );
      if (res.conflict) {
        setSendState({
          status: 'error',
          message: res.conflictMessage ?? 'Version conflict',
        });
        return;
      }
      setSubmitted(true);
      setSendState({ status: 'sent' });
      onSnapshotUpdated?.(res.snapshot as SurfaceSnapshot<'form'>);
    } catch (err) {
      setSendState({
        status: 'error',
        message: err instanceof Error ? err.message : 'Submission failed',
      });
    }
  };

  const errorCount = Object.keys(errors).length;
  const sending = sendState.status === 'sending';
  const sendError = sendState.status === 'error' ? sendState.message : null;

  const workingSpec = useMemo<FormSpec>(
    () => ({ ...snapshot.spec, values, submitted }),
    [snapshot.spec, values, submitted]
  );

  const renderField = (field: FormField) => {
    const fieldId = `ks-form-${snapshot.id}-${field.name}`;
    const val = values[field.name];
    const err = errors[field.name];
    const opts = normalizeOptions(field.options);

    return (
      <div key={field.name} className="ksp-field" data-testid={`form-field-${field.name}`}>
        <div className="ksp-field__head">
          <label className="ksp-field__label" htmlFor={fieldId}>
            {field.label}
            {field.required ? (
              <span className="ksp-field__req" aria-hidden="true">
                *
              </span>
            ) : null}
          </label>
        </div>
        {field.description ? <p className="ksp-field__desc">{field.description}</p> : null}

        {field.type === 'text' ? (
          <input
            id={fieldId}
            type="text"
            className="ksp-input"
            value={String(val ?? '')}
            placeholder={field.placeholder}
            required={field.required}
            onChange={(ev) => setFieldValue(field.name, ev.target.value)}
          />
        ) : field.type === 'textarea' ? (
          <textarea
            id={fieldId}
            className="ksp-textarea"
            value={String(val ?? '')}
            placeholder={field.placeholder}
            required={field.required}
            onChange={(ev) => setFieldValue(field.name, ev.target.value)}
          />
        ) : field.type === 'number' ? (
          <input
            id={fieldId}
            type="number"
            className="ksp-input"
            value={val === '' || val == null ? '' : String(val)}
            min={field.min}
            max={field.max}
            step={field.step}
            placeholder={field.placeholder}
            onChange={(ev) =>
              setFieldValue(
                field.name,
                ev.target.value === '' ? '' : Number(ev.target.value)
              )
            }
          />
        ) : field.type === 'date' ? (
          <input
            id={fieldId}
            type="date"
            className="ksp-input"
            value={String(val ?? '')}
            onChange={(ev) => setFieldValue(field.name, ev.target.value)}
          />
        ) : field.type === 'slider' ? (
          <div className="ksp-slider-row">
            <input
              id={fieldId}
              type="range"
              min={field.min ?? 0}
              max={field.max ?? 100}
              step={field.step ?? 1}
              value={typeof val === 'number' ? val : Number(val ?? field.min ?? 0)}
              onChange={(ev) => setFieldValue(field.name, Number(ev.target.value))}
            />
            <span className="ksp-slider-val" data-testid={`slider-val-${field.name}`}>
              {typeof val === 'number' ? val : Number(val ?? field.min ?? 0)}
            </span>
          </div>
        ) : field.type === 'checkbox' ? (
          <label className={`ksp-option-item${val ? ' ksp-option-item--checked' : ''}`}>
            <input
              id={fieldId}
              type="checkbox"
              checked={Boolean(val)}
              onChange={(ev) => setFieldValue(field.name, ev.target.checked)}
            />
            <span>{field.placeholder ?? field.label}</span>
          </label>
        ) : field.type === 'select' ? (
          <>
            <select
              id={fieldId}
              className="ksp-select"
              value={customEnabled[field.name] ? CUSTOM_SENTINEL : String(val ?? '')}
              onChange={(ev) => {
                if (ev.target.value === CUSTOM_SENTINEL) {
                  setCustomEnabled((prev) => ({ ...prev, [field.name]: true }));
                  setFieldValue(field.name, customDrafts[field.name] ?? '');
                } else {
                  setCustomEnabled((prev) => ({ ...prev, [field.name]: false }));
                  setFieldValue(field.name, ev.target.value);
                }
              }}
            >
              <option value="">{field.placeholder ?? 'Select…'}</option>
              {opts.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
              {field.custom ? <option value={CUSTOM_SENTINEL}>Other / custom…</option> : null}
            </select>
            {field.custom && customEnabled[field.name] ? (
              <input
                type="text"
                className="ksp-input"
                placeholder={t('formCustomPlaceholder')}
                aria-label={`${field.label} custom answer`}
                value={customDrafts[field.name] ?? ''}
                onChange={(ev) => {
                  const next = ev.target.value;
                  setCustomDrafts((prev) => ({ ...prev, [field.name]: next }));
                  setFieldValue(field.name, next);
                }}
              />
            ) : null}
          </>
        ) : field.type === 'radio' ? (
          <div className="ksp-option-list" role="radiogroup" aria-label={field.label}>
            {opts.map((opt) => {
              const checked = !customEnabled[field.name] && val === opt.value;
              return (
                <label
                  key={opt.value}
                  className={`ksp-option-item${checked ? ' ksp-option-item--checked' : ''}`}
                >
                  <input
                    type="radio"
                    name={fieldId}
                    checked={checked}
                    onChange={() => {
                      setCustomEnabled((prev) => ({ ...prev, [field.name]: false }));
                      setFieldValue(field.name, opt.value);
                    }}
                  />
                  <span className="ksp-option-item__text">
                    <span>{opt.label}</span>
                    {opt.description ? (
                      <span className="ksp-option-item__desc">{opt.description}</span>
                    ) : null}
                  </span>
                </label>
              );
            })}
            {field.custom ? (
              <label
                className={`ksp-option-item${
                  customEnabled[field.name] ? ' ksp-option-item--checked' : ''
                }`}
              >
                <input
                  type="radio"
                  name={fieldId}
                  checked={Boolean(customEnabled[field.name])}
                  onChange={() => {
                    setCustomEnabled((prev) => ({ ...prev, [field.name]: true }));
                    setFieldValue(field.name, customDrafts[field.name] ?? '');
                  }}
                />
                <span className="ksp-option-item__text" style={{ flex: 1 }}>
                  <span>Other</span>
                  {customEnabled[field.name] ? (
                    <input
                      type="text"
                      className="ksp-input"
                      placeholder={t('formCustomPlaceholder')}
                      aria-label={`${field.label} custom answer`}
                      value={customDrafts[field.name] ?? ''}
                      onChange={(ev) => {
                        const next = ev.target.value;
                        setCustomDrafts((prev) => ({ ...prev, [field.name]: next }));
                        setFieldValue(field.name, next);
                      }}
                    />
                  ) : null}
                </span>
              </label>
            ) : null}
          </div>
        ) : (
          /* multiselect */
          <div className="ksp-option-list" role="group" aria-label={field.label}>
            {opts.map((opt) => {
              const selectedArr = Array.isArray(val) ? (val as string[]) : [];
              const checked = selectedArr.includes(opt.value);
              return (
                <label
                  key={opt.value}
                  className={`ksp-option-item${checked ? ' ksp-option-item--checked' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(ev) => {
                      const next = ev.target.checked
                        ? [...selectedArr, opt.value]
                        : selectedArr.filter((v) => v !== opt.value);
                      setFieldValue(field.name, next);
                    }}
                  />
                  <span className="ksp-option-item__text">
                    <span>{opt.label}</span>
                    {opt.description ? (
                      <span className="ksp-option-item__desc">{opt.description}</span>
                    ) : null}
                  </span>
                </label>
              );
            })}
            {field.custom ? (
              <div className="ksp-check-add">
                <input
                  type="text"
                  className="ksp-input"
                  placeholder={t('formCustomPlaceholder')}
                  aria-label={`${field.label} custom answer`}
                  value={customDrafts[field.name] ?? ''}
                  onChange={(ev) => {
                    const next = ev.target.value;
                    const prevCustom = (customDrafts[field.name] ?? '').trim();
                    setCustomDrafts((prev) => ({ ...prev, [field.name]: next }));
                    const selectedArr = Array.isArray(val) ? (val as string[]) : [];
                    const withoutPrev = prevCustom
                      ? selectedArr.filter((v) => v !== prevCustom)
                      : selectedArr;
                    const trimmed = next.trim();
                    setFieldValue(
                      field.name,
                      trimmed ? [...withoutPrev, trimmed] : withoutPrev
                    );
                  }}
                />
              </div>
            ) : null}
          </div>
        )}

        {err ? (
          <p className="ksp-field__error" role="alert">
            {err}
          </p>
        ) : null}
      </div>
    );
  };

  const footerOverride = submitted ? (
    <footer className="ks-footer" data-testid="surface-footer">
      <span className="ks-footer__status ks-footer__status--ok" data-testid="form-submitted-status">
        <CheckCircle2 size={13} aria-hidden="true" />
        <span>{t('formSubmitted')}</span>
      </span>
    </footer>
  ) : (
    <footer className="ks-footer" data-testid="surface-footer">
      {sendError ? (
        <span className="ks-footer__status ks-footer__status--err" title={sendError}>
          <AlertCircle size={13} aria-hidden="true" />
          <span>{sendError}</span>
        </span>
      ) : errorCount > 0 ? (
        <span className="ks-footer__status ks-footer__status--err">
          <AlertCircle size={13} aria-hidden="true" />
          <span>
            {errorCount} field{errorCount === 1 ? '' : 's'} need attention
          </span>
        </span>
      ) : (
        <span className="ks-footer__guide">Fill out the fields above and submit</span>
      )}
      <button
        type="button"
        className="ks-btn ks-btn--primary"
        disabled={sending}
        data-testid="form-submit-btn"
        onClick={() => void handleSubmit()}
      >
        {sending ? (
          <Loader2 size={12} className="ks-spin" aria-hidden="true" />
        ) : sendError ? (
          <RefreshCw size={12} aria-hidden="true" />
        ) : (
          <Send size={12} aria-hidden="true" />
        )}
        <span>
          {sending
            ? t('sending')
            : sendError
              ? t('retry')
              : snapshot.spec.submitLabel ?? t('submitForm')}
        </span>
      </button>
    </footer>
  );

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="form"
      title={snapshot.title}
      version={snapshot.version}
      spec={workingSpec}
      workspacePath={workspacePath}
      metaText={`${snapshot.spec.fields.length} fields`}
      bodyVariant="panel"
      footerOverride={footerOverride}
      pinned={pinned}
      expanded={expanded}
      presentation={presentation}
      onTogglePin={onTogglePin}
      onToggleExpand={onToggleExpand}
    >
      <div className="ksp-panel">
        {submitted ? (
          <div className="ksp-form-receipt" data-testid="form-receipt">
            <div className="ksp-form-receipt__head">
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>{t('formSubmitted')}</span>
            </div>
            <dl className="ksp-form-receipt__grid">
              {snapshot.spec.fields.map((field) => (
                <React.Fragment key={field.name}>
                  <dt>{field.label}</dt>
                  <dd>{formatReceiptValue(values[field.name])}</dd>
                </React.Fragment>
              ))}
            </dl>
          </div>
        ) : (
          <form className="ksp-form" onSubmit={(ev) => void handleSubmit(ev)} noValidate>
            {snapshot.spec.description ? (
              <p className="ksp-form__desc">{snapshot.spec.description}</p>
            ) : null}
            {snapshot.spec.fields.map(renderField)}
          </form>
        )}
      </div>
    </SurfaceCardFrame>
  );
};
