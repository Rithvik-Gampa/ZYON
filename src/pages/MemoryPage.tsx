import { BRAND } from '../../shared/brand';
import { bankLabel } from '../../shared/storage';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Bookmark, BriefcaseBusiness, Check, Cloud, Edit3, GitCompareArrows,
  HardDrive, LayoutPanelTop, MapPin, Plus, Search, Signpost, Tag,
  Trash2, TriangleAlert, UsersRound, Volume2, X,
} from 'lucide-react';
import { ConsentMemoryModal } from '../components/ConsentMemoryModal';
import { deleteObservation, retainObservation, updateObservation } from '../services/api';
import {
  formatCategoryLabel, formatDisplayTime, formatSourceLabel,
  type HindsightStatus, type MemoryCategory, type MemoryRecord, type MemorySource,
} from '../types';
import './memory.css';

interface MemoryPageProps {
  memories: MemoryRecord[];
  memoryStatus: HindsightStatus | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  autoSpeak?: boolean;
  onSpeakText: (text: string, opts?: { force?: boolean }) => void;
  onCompareMemory: (memoryId: string) => void;
  onAnnounce: (msg: string, priority?: 'polite' | 'assertive') => void;
  voiceSearchSignal?: { nonce: number; query: string } | null;
}

const categories = {
  belongings: BriefcaseBusiness,
  room_layout: LayoutPanelTop,
  signage: Signpost,
  safety_note: TriangleAlert,
  people_context: UsersRound,
  general: Bookmark,
} satisfies Record<MemoryCategory, typeof Bookmark>;

const sourceOptions = [
  { id: 'all', label: 'All' },
  { id: 'user_confirmed', label: 'My notes' },
  { id: 'ai_observed', label: 'AI' },
] as const;

const dayFormatter = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function recordedAt(iso: string, formatter: Intl.DateTimeFormat): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? formatter.format(date) : 'Time unavailable';
}

function CategoryOptions() {
  return (Object.keys(categories) as MemoryCategory[]).map((key) => (
    <option key={key} value={key}>{formatCategoryLabel(key)}</option>
  ));
}

type RowAction = { id: string; action: 'edit' | 'delete' };

interface EditProps {
  memory: MemoryRecord;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}

function EditObservation({ memory, busy, onCancel, onSubmit }: EditProps) {
  return (
    <form className="memory-editor" onSubmit={onSubmit} aria-label="Edit observation">
      <label>
        Observation description
        <textarea
          className="field" name="description" required minLength={3} maxLength={1500}
          rows={3} defaultValue={memory.description} autoFocus readOnly={busy}
        />
      </label>
      <div className="memory-editor-fields">
        <label>
          Category
          <select className="field" name="category" defaultValue={memory.category} disabled={busy}>
            <CategoryOptions />
          </select>
        </label>
        <label>
          Information source
          <select className="field" name="source" defaultValue={memory.source} disabled={busy}>
            <option value="user_confirmed">User-confirmed</option>
            <option value="ai_observed">AI-observed</option>
          </select>
        </label>
        <label>
          Object (optional)
          <input className="field" name="objectLabel" defaultValue={memory.objectLabel ?? ''} maxLength={120} readOnly={busy} />
        </label>
        <label>
          Location (optional)
          <input className="field" name="locationHint" defaultValue={memory.locationHint ?? ''} maxLength={200} readOnly={busy} />
        </label>
      </div>
      {memory.provider === 'hindsight' && (
        <p className="memory-secondary">These edits only update the local record. Hindsight keeps the original observation.</p>
      )}
      <div className="memory-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          <Check aria-hidden="true" /> {busy ? 'Saving…' : 'Save changes'}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

function EmptyLibraryMark() {
  return (
    <svg className="memory-empty-mark" width="124" height="100" viewBox="0 0 124 100" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="bookmark-light" x1="0" x2="1" y1="0" y2="1">
          <stop stopColor="var(--cyan)" />
          <stop offset=".53" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--violet)" />
        </linearGradient>
      </defs>
      <g stroke="url(#bookmark-light)" strokeWidth="1.8" strokeLinejoin="round">
        <path d="M41 29a7 7 0 0 1 7-7h28a7 7 0 0 1 7 7v49L62 65 41 78z" fill="url(#bookmark-light)" fillOpacity=".13" />
        <path d="M18 69c-10-9 12-25 23-31m42-12c17-3 27-1 26 6-1 10-21 23-43 31-23 8-42 10-48 6z" strokeWidth="1.1" opacity=".65" />
      </g>
      <g fill="var(--cyan)">
        <path d="M62 31c1 9 2 10 11 11-9 1-10 2-11 11-1-9-2-10-11-11 9-1 10-2 11-11Z" />
        <circle cx="24" cy="33" r="1.6" />
        <circle cx="99" cy="64" r="1.5" />
        <circle cx="89" cy="51" r="2.7" />
        <circle cx="30" cy="71" r="2.3" />
      </g>
    </svg>
  );
}

export function MemoryPage({
  memories, memoryStatus, loading, onRefresh, autoSpeak, onSpeakText, onCompareMemory, onAnnounce, voiceSearchSignal,
}: MemoryPageProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | MemoryCategory>('all');
  const [source, setSource] = useState<'all' | MemorySource>('all');
  const [adding, setAdding] = useState(false);
  const [active, setActive] = useState<RowAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef<RowAction | 'results' | null>(null);

  const remote = memoryStatus?.mode === 'hindsight';
  const destination = remote ? `Hindsight (${bankLabel(memoryStatus.bankId)})` : 'Local SQLite demo';

  useEffect(() => {
    if (!voiceSearchSignal) return;
    setCategory('all');
    setSource('all');
    setQuery(voiceSearchSignal.query);
    onAnnounce(`Searching memories for ${voiceSearchSignal.query}.`);
  }, [voiceSearchSignal, onAnnounce]);

  // Changing a category or removing the record may also remove the invoking button.
  useEffect(() => {
    if (active || !restoreFocus.current || busy) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    const button = target === 'results' ? null : document.getElementById(`memory-${target.action}-${target.id}`);
    (button ?? resultsHeading.current)?.focus();
  }, [active, busy]);

  const filtered = useMemo(() => {
    const search = query.trim().toLowerCase();
    return memories.filter((memory) => {
      if (category !== 'all' && memory.category !== category) return false;
      if (source !== 'all' && memory.source !== source) return false;
      return !search || [
        memory.description, memory.objectLabel, memory.locationHint, memory.category, formatCategoryLabel(memory.category),
      ].join(' ').toLowerCase().includes(search);
    });
  }, [memories, query, category, source]);

  const resetFilters = () => {
    setQuery('');
    setSource('all');
    setCategory('all');
  };

  const clearFeedback = () => {
    setError(null);
    setNotice('');
  };

  const openAction = (row: RowAction) => {
    clearFeedback();
    setActive(row);
  };

  const cancelAction = () => {
    restoreFocus.current = active;
    setActive(null);
    clearFeedback();
  };

  const mutate = async (perform: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    clearFeedback();
    try {
      const message = await perform();
      restoreFocus.current = adding ? 'results' : active;
      setActive(null);
      setAdding(false);
      setNotice(message);
      onAnnounce(message);
      try {
        await onRefresh();
      } catch {
        // The write completed. Retrying it would risk creating a duplicate.
        setError('The change was saved, but the list could not refresh. Reload to see your updated memories.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update your memories. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const add = (data: Parameters<typeof retainObservation>[0]) => {
    void mutate(async () => {
      const response = await retainObservation(data);
      resetFilters();
      if (autoSpeak) onSpeakText(BRAND.saved);
      return response.notice;
    });
  };

  const edit = (e: FormEvent<HTMLFormElement>, id: string) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const description = String(data.get('description')).trim();
    if (description.length < 3) {
      setError('Enter an observation with at least three characters.');
      return;
    }
    void mutate(async () => {
      await updateObservation(id, {
        description,
        category: data.get('category') as MemoryCategory,
        source: data.get('source') as MemorySource,
        objectLabel: String(data.get('objectLabel')).trim() || null,
        locationHint: String(data.get('locationHint')).trim() || null,
      });
      return 'Observation updated.';
    });
  };

  const refresh = async () => {
    clearFeedback();
    setBusy(true);
    try {
      await onRefresh();
    } catch {
      setError('Could not reach your memory library. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const hasFilter = Boolean(query.trim()) || category !== 'all' || source !== 'all';
  const rowVisible = active && filtered.some((item) => item.id === active.id);
  const addButton = (
    <button
      type="button" className="btn btn-primary" aria-haspopup="dialog"
      onClick={() => { clearFeedback(); setAdding(true); }} disabled={busy || !memoryStatus}
    >
      <Plus aria-hidden="true" /> Add observation
    </button>
  );

  return (
    <div className="memory-space">
      <div className="memory-head">
        <div>
          <h1 className="page-title">Memory library</h1>
          <p className="page-intro">These are earlier observations. Your surroundings may have changed.</p>
        </div>
        {memories.length > 0 && addButton}
      </div>

      <section className="memory-tools" aria-label="Search and filter memories">
        <div className="memory-search">
          <label className="sr-only" htmlFor="memory-search">Search saved observations</label>
          <Search aria-hidden="true" size={21} />
          <input
            id="memory-search" className="field" type="search" placeholder="Search your memories"
            value={query} onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <label>
          <span className="sr-only">Filter by category</span>
          <select
            id="memory-category-filter" className="field" value={category}
            onChange={(e) => setCategory(e.target.value as typeof category)}
          >
            <option value="all">All categories</option>
            <CategoryOptions />
          </select>
        </label>
        <div className="memory-choice" role="group" aria-label="Filter by source">
          {sourceOptions.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={source === id} onClick={() => setSource(id)}>{label}</button>
          ))}
        </div>
      </section>

      {notice && <p className="memory-notice">{notice}</p>}
      {error && !adding && !rowVisible && <p className="memory-error" role="alert">{error}</p>}
      <section aria-labelledby="library-results">
        <div className="memory-index">
          <h2 id="library-results" tabIndex={-1} ref={resultsHeading} aria-live="polite" aria-atomic="true">
              {loading ? 'Loading memories…' : !memoryStatus ? 'Memory unavailable' :
                hasFilter ? `${filtered.length} of ${memories.length} ${memories.length === 1 ? 'memory' : 'memories'}` :
                  `${memories.length} saved ${memories.length === 1 ? 'observation' : 'observations'}`}
          </h2>
          {memoryStatus && (
            <span className="memory-provider">
              {remote ? <Cloud aria-hidden="true" size={17} /> : <HardDrive aria-hidden="true" size={17} />}
              {remote ? 'Hindsight memory' : 'Local SQLite demo'}
            </span>
          )}
        </div>

        {!loading && !memoryStatus && (
          <div className="memory-empty panel">
            <p>We couldn’t load your saved observations.</p>
            <button type="button" className="btn" disabled={busy} onClick={refresh}>Try again</button>
          </div>
        )}
        {!loading && memoryStatus && !filtered.length && (
          <div className="memory-empty panel">
            {memories.length === 0 ? (
              <>
                <EmptyLibraryMark />
                <h3>Your first memory</h3>
                <p>Record a detail you want to find later, like where you left your keys.</p>
                {addButton}
              </>
            ) : (
              <>
                <Search aria-hidden="true" size={32} />
                <h3>No matching memories</h3>
                <p>Try another word or clear your filters to see all observations.</p>
                <button
                  type="button" className="btn" onClick={() => {
                    resetFilters();
                    document.getElementById('memory-search')?.focus();
                  }}
                >
                  <X aria-hidden="true" /> Clear search and filters
                </button>
              </>
            )}
          </div>
        )}

        {!loading && filtered.length > 0 && (
          <ul className="memory-timeline" aria-label="Saved observations">
            {filtered.map((memory, i) => {
              const Icon = categories[memory.category] ?? Bookmark;
              const day = recordedAt(memory.createdAt, dayFormatter);
              const newDay = i === 0 || day !== recordedAt(filtered[i - 1].createdAt, dayFormatter);
              const editing = active?.id === memory.id && active.action === 'edit';
              const deleting = active?.id === memory.id && active.action === 'delete';
              return (
                <li key={memory.id}>
                  {newDay && <h3 className="memory-date">{day}</h3>}
                  <article
                    className="memory-row" aria-label={`${formatCategoryLabel(memory.category)}, ${formatDisplayTime(memory.createdAt)}`}
                    onKeyDown={(e) => {
                      if (!busy && (editing || deleting) && e.key === 'Escape') {
                        e.preventDefault();
                        cancelAction();
                      }
                    }}
                  >
                    <div className="memory-metadata">
                      <span className="memory-category">
                        <Icon size={17} aria-hidden="true" />{formatCategoryLabel(memory.category)}
                      </span>
                      <time dateTime={memory.createdAt}>{recordedAt(memory.createdAt, timeFormatter)}</time>
                      <span>{formatSourceLabel(memory.source)}</span>
                      <span>{memory.provider === 'hindsight' ? 'Hindsight' : 'SQLite demo'}</span>
                    </div>
                    {editing ? (
                      <EditObservation
                        memory={memory} busy={busy} onCancel={cancelAction} onSubmit={(e) => edit(e, memory.id)}
                      />
                    ) : (
                      <>
                        <p className="memory-description">{memory.description}</p>
                        {(memory.objectLabel || memory.locationHint) && (
                          <div className="memory-details">
                            {memory.objectLabel && <span><Tag size={16} aria-hidden="true" />{memory.objectLabel}</span>}
                            {memory.locationHint && <span><MapPin size={16} aria-hidden="true" />{memory.locationHint}</span>}
                          </div>
                        )}
                        {deleting ? (
                          <div className="memory-confirm" role="group" aria-labelledby="confirm-remove-title">
                            <p id="confirm-remove-title">
                              {memory.provider === 'hindsight'
                                ? 'Permanently delete this Hindsight document, all its associated memories and the local record?'
                                : 'Permanently delete this saved observation?'}
                            </p>
                            <div className="memory-actions">
                              <button type="button" className="btn" autoFocus onClick={cancelAction} disabled={busy}>Cancel</button>
                              <button
                                type="button" className="btn btn-danger" disabled={busy}
                                onClick={() => void mutate(async () => (await deleteObservation(memory.id)).message)}
                              >
                                <Trash2 aria-hidden="true" /> {busy ? 'Deleting…' : 'Confirm delete'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="memory-actions">
                            <button
                              type="button" className="btn btn-quiet" aria-label={`Read aloud, ${memory.description}`}
                              onClick={() => onSpeakText(
                                `Saved on ${formatDisplayTime(memory.createdAt)}. ${memory.description}. This observation may have changed.`,
                                { force: true },
                              )}
                            >
                              <Volume2 aria-hidden="true" /> Read aloud
                            </button>
                            <button
                              type="button" className="btn btn-quiet" aria-label={`Compare with a new image, ${memory.description}`}
                              onClick={() => onCompareMemory(memory.id)}
                            >
                              <GitCompareArrows aria-hidden="true" /> Compare
                            </button>
                            <button
                              type="button" className="btn btn-quiet memory-edit" id={`memory-edit-${memory.id}`}
                              aria-label={`Edit observation, ${memory.description}`} disabled={busy}
                              onClick={() => openAction({ id: memory.id, action: 'edit' })}
                            >
                              <Edit3 aria-hidden="true" /> Edit
                            </button>
                            <button
                              type="button" className="btn btn-quiet memory-remove" id={`memory-delete-${memory.id}`}
                              aria-label={`Delete observation, ${memory.description}`} disabled={busy}
                              onClick={() => openAction({ id: memory.id, action: 'delete' })}
                            >
                              <Trash2 aria-hidden="true" /> Delete
                            </button>
                          </div>
                        )}
                      </>
                    )}
                    {(deleting || editing) && error && !adding && <p role="alert" className="memory-error">{error}</p>}
                  </article>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {adding && (
        <ConsentMemoryModal
          title="Add observation" initialDescription="" initialCategory="belongings" initialSource="user_confirmed"
          memoryModeLabel={destination} saving={busy} saveError={error}
          onCancel={() => { if (!busy) { setAdding(false); clearFeedback(); } }} onConfirm={add}
        />
      )}
    </div>
  );
}
