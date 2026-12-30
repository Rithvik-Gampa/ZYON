import { BRAND } from '../../shared/brand';
import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { BookmarkPlus, ShieldCheck, X } from 'lucide-react';
import { formatCategoryLabel, type MemoryCategory, type MemorySource } from '../types';
import './guided-dialogs.css';

interface ConsentMemoryModalProps {
  title?: string;
  initialDescription: string;
  initialCategory?: MemoryCategory;
  initialSource?: MemorySource;
  initialObjectLabel?: string | null;
  initialLocationHint?: string | null;
  memoryModeLabel: string;
  saving?: boolean;
  saveError?: string | null;
  onCancel: () => void;
  onConfirm: (payload: {
    description: string;
    category: MemoryCategory;
    source: MemorySource;
    objectLabel?: string;
    locationHint?: string;
    userConsent: boolean;
  }) => void;
}

const categories: MemoryCategory[] = [
  'belongings', 'room_layout', 'signage', 'safety_note', 'people_context', 'general',
];

export function ConsentMemoryModal({
  title = 'Review your observation',
  initialDescription,
  initialCategory = 'belongings',
  initialSource = 'user_confirmed',
  initialObjectLabel,
  initialLocationHint,
  memoryModeLabel,
  saving = false,
  saveError,
  onCancel,
  onConfirm,
}: ConsentMemoryModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const consentField = useRef<HTMLInputElement>(null);
  const [description, setDescription] = useState(initialDescription);
  const [category, setCategory] = useState<MemoryCategory>(initialCategory);
  const [source, setSource] = useState<MemorySource>(initialSource);
  const [objectLabel, setObjectLabel] = useState(initialObjectLabel ?? '');
  const [locationHint, setLocationHint] = useState(initialLocationHint ?? '');
  const [consentChecked, setConsentChecked] = useState(false);
  const [validation, setValidation] = useState<'description' | 'consent' | null>(null);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    // showModal makes the rest of the app inert and restores focus on close.
    modal.showModal();
    descriptionField.current?.focus({ preventScroll: true });
    return () => modal.close();
  }, []);

  const handleKeys = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') event.stopPropagation();
    if (event.key !== 'Tab') return;
    event.stopPropagation();
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (event.shiftKey && event.target === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (description.trim().length < 3 || description.trim().length > 1500) {
      setValidation('description');
      descriptionField.current?.focus();
      return;
    }
    if (!consentChecked) {
      setValidation('consent');
      consentField.current?.focus();
      return;
    }
    setValidation(null);
    onConfirm({
      description: description.trim(),
      category,
      source,
      objectLabel: objectLabel.trim() || undefined,
      locationHint: locationHint.trim() || undefined,
      userConsent: true,
    });
  };

  return (
    <dialog ref={dialog} className="guided-dialog memory-consent"
      aria-modal="true" aria-labelledby="consent-modal-title" aria-describedby="consent-destination"
      onKeyDown={handleKeys}
      onCancel={event => {
        event.preventDefault();
        if (!saving) onCancel();
      }}>
      <div className="guided-heading">
        <div>
          <p className="eyebrow"><ShieldCheck aria-hidden="true" size={17} /> Memory</p>
          <h2 id="consent-modal-title">{title}</h2>
        </div>
        <button type="button" className="icon-btn" onClick={onCancel} disabled={saving} aria-label="Close confirmation dialog">
          <X size={21} aria-hidden="true" />
        </button>
      </div>

      <p className="guided-note" id="consent-destination">
        <strong>{memoryModeLabel}</strong> will store this observation with a timestamp.
        {' '}Details may change after you save it.
      </p>

      <form noValidate onSubmit={handleSubmit} className="consent-form">
        <label>
          Observation description
          <textarea
            id="consent-desc" className="field" ref={descriptionField} rows={3}
            value={description} required minLength={3} maxLength={1500}
            disabled={saving} aria-invalid={validation === 'description'}
            aria-describedby={validation === 'description' ? 'consent-validation' : undefined}
            onChange={e => {
              setDescription(e.target.value);
              if (validation === 'description') setValidation(null);
            }}
            placeholder="I left my blue backpack beside the front desk."
          />
        </label>
        <div className="consent-pair">
          <label>
            Category
            <select className="field" id="consent-category" value={category} disabled={saving}
              onChange={e => setCategory(e.target.value as MemoryCategory)}>
              {categories.map(id => <option key={id} value={id}>{formatCategoryLabel(id)}</option>)}
            </select>
          </label>
          <label>
            Information source
            <select className="field" id="consent-source" value={source} disabled={saving}
              onChange={e => setSource(e.target.value as MemorySource)}>
              <option value="user_confirmed">User-confirmed</option>
              <option value="ai_observed">AI-observed</option>
            </select>
          </label>
          <label>
            Main object (optional)
            <input id="consent-object" className="field" type="text" value={objectLabel} maxLength={120}
              disabled={saving} onChange={e => setObjectLabel(e.target.value)} placeholder="Blue backpack" />
          </label>
          <label>
            Location note (optional)
            <input id="consent-location" className="field" type="text" value={locationHint} maxLength={200}
              disabled={saving} onChange={e => setLocationHint(e.target.value)} placeholder="Beside the front desk" />
          </label>
        </div>
        <label className="consent-check">
          <input ref={consentField} type="checkbox" checked={consentChecked} required disabled={saving}
            aria-invalid={validation === 'consent'}
            aria-describedby={validation === 'consent' ? 'consent-validation' : undefined}
            onChange={e => {
              setConsentChecked(e.target.checked);
              if (validation === 'consent') setValidation(null);
            }} />
          <span>I give {BRAND.name} permission to save this observation for future recall.</span>
        </label>

        {(validation || saveError) && (
          <p role="alert" id="consent-validation" className="consent-error">
            {validation === 'description' ? 'Describe your observation using 3 to 1,500 characters.'
              : validation === 'consent' ? 'Check the permission box before saving.' : saveError}
          </p>
        )}
        <div className="guided-footer">
          <button type="button" className="btn btn-quiet" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="submit" className="btn btn-primary" aria-disabled={saving} aria-live="polite">
            <BookmarkPlus size={19} aria-hidden="true" />{saving ? 'Saving…' : 'Save observation'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
