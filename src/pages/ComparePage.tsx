import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Camera, CameraOff, Clock3, GitCompareArrows, GraduationCap, ImagePlus,
  Loader2, ScanEye, ShieldAlert, Upload, Volume2, X,
} from 'lucide-react';
import { compareObservation, urlToDataUrl } from '../services/api';
import {
  SAMPLE_CLASSROOM_AFTER_URL, SAMPLE_CLASSROOM_BEFORE_URL,
  formatDisplayTime, formatSourceLabel,
  type AppSettings, type ComparisonAnalysis, type MemoryRecord,
} from '../types';
import './memory.css';

interface ComparePageProps {
  memories: MemoryRecord[];
  selectedMemoryId: string | null;
  onSelectMemoryId: (id: string | null) => void;
  settings: AppSettings;
  onSpeakText: (text: string, opts?: { force?: boolean }) => void;
  onAnnounce: (msg: string) => void;
}

type Comparison = Awaited<ReturnType<typeof compareObservation>>;
type Photo = Awaited<ReturnType<typeof urlToDataUrl>> & { label: string; alt: string };

const CHANGE_STATUS_LABELS: Record<ComparisonAnalysis['changeStatus'], string> = {
  possible_change: 'Possible change observed',
  consistent: 'Appears consistent',
  not_visible: 'Item not clearly visible',
  uncertain: 'Uncertain comparison',
};

// Only an explicit classroom demo supplies a previous image. Stored records are text.
const SAMPLE_NOTE = 'A blue backpack was on the floor against the front desk in Room 204.';
const AFTER_DESCRIPTION = 'Classroom sample with a blue backpack on the floor by a student chair.';

async function readPhoto(file: File): Promise<Photo> {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
    throw new Error('Choose a JPEG, PNG, WebP or GIF image.');
  }
  if (file.size > 8_999_970) throw new Error('Choose a photo smaller than 9 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { ...await urlToDataUrl(url), label: file.name, alt: `Uploaded photo, ${file.name}` };
  } catch {
    throw new Error('Unable to read this photo. Try a different image.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Findings({ result, onSpeakText }: { result: Comparison; onSpeakText: ComparePageProps['onSpeakText'] }) {
  const { comparison, previousObservation, previousTimestamp, comparedAt } = result;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [result]);

  const readFindings = () => {
    const text = [
      comparison.summary,
      `Earlier observation. ${previousObservation}`,
      comparison.currentObservation && `New photo. ${comparison.currentObservation}`,
      comparison.differences.length > 0 && `Differences. ${comparison.differences.join('. ')}`,
      comparison.similarities.length > 0 && `Similarities. ${comparison.similarities.join('. ')}`,
      comparison.identityCaution, comparison.uncertaintyNotes,
    ].filter(Boolean).join(' ');
    onSpeakText(text, { force: true });
  };

  return (
    <section className="panel compare-findings" aria-labelledby="findings-heading">
      <div className="memory-head">
        <div>
          <h2 id="findings-heading" ref={heading} tabIndex={-1}>Comparison findings</h2>
          <p className="memory-secondary">Compared <time dateTime={comparedAt}>{formatDisplayTime(comparedAt)}</time></p>
        </div>
        <button type="button" className="btn" onClick={readFindings}>
          <Volume2 aria-hidden="true" /> Read aloud
        </button>
      </div>
      <div className="compare-summary" data-change={comparison.changeStatus}>
        <h3>{CHANGE_STATUS_LABELS[comparison.changeStatus]}</h3>
        <p>{comparison.summary}</p>
      </div>
      <div className="compare-columns">
        <div>
          <h3>Earlier observation</h3>
          <p>{previousObservation}</p>
          {previousTimestamp && <p className="memory-secondary">Recorded {previousTimestamp}</p>}
        </div>
        <div>
          <h3>New image evidence</h3>
          <p>{comparison.currentObservation || 'No clear description of the new image was returned.'}</p>
        </div>
        <div>
          <h3>Differences</h3>
          {comparison.differences.length > 0
            ? <ul>{comparison.differences.map((item, i) => <li key={i}>{item}</li>)}</ul>
            : <p>No clear differences reported.</p>}
        </div>
        <div>
          <h3>Similarities</h3>
          {comparison.similarities.length > 0
            ? <ul>{comparison.similarities.map((item, i) => <li key={i}>{item}</li>)}</ul>
            : <p>No clearly matching details reported.</p>}
        </div>
      </div>
      <div className="compare-limits">
        <ShieldAlert size={22} aria-hidden="true" />
        <div>
          <h3>What remains uncertain</h3>
          <p>{comparison.identityCaution}</p>
          <p>{comparison.uncertaintyNotes}</p>
        </div>
      </div>
    </section>
  );
}

export function ComparePage({
  memories, selectedMemoryId, onSelectMemoryId, settings, onSpeakText, onAnnounce,
}: ComparePageProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const comparisonAlert = useRef<HTMLParagraphElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const photoGeneration = useRef(0);
  const compareGeneration = useRef(0);
  const completedAt = useRef(0);

  const [custom, setCustom] = useState(false);
  const [note, setNote] = useState('');
  const [focusObject, setFocusObject] = useState('');
  const [demo, setDemo] = useState(false);
  const [demoFocus, setDemoFocus] = useState('blue backpack');
  const [camera, setCamera] = useState<'off' | 'starting' | 'live'>('off');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [reading, setReading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [result, setResult] = useState<Comparison | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);

  const selected = memories.find((m) => m.id === selectedMemoryId) ?? memories[0] ?? null;
  const saved = !custom && !demo ? selected : null;
  const previous = demo ? SAMPLE_NOTE : saved?.description ?? note.trim();
  const focus = demo ? demoFocus : focusObject;
  const noteError = !demo && !saved && previous.length < 3 && compareError;

  useEffect(() => {
    // A record selected earlier may have since been deleted.
    if ((selected?.id ?? null) !== selectedMemoryId) onSelectMemoryId(selected?.id ?? null);
  }, [selected?.id, selectedMemoryId, onSelectMemoryId]);

  useEffect(() => {
    // Findings always belong to the exact inputs that produced them.
    setResult(null);
    setCompareError(null);
    setComparing(false);
    return () => { compareGeneration.current++; };
  }, [saved?.id, saved?.updatedAt, previous, focus, photo, demo, camera, settings.responseLength]);

  useEffect(() => {
    if (compareError) comparisonAlert.current?.scrollIntoView({ block: 'nearest' });
  }, [compareError]);

  const releaseCamera = () => {
    photoGeneration.current++;
    streamRef.current?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  };

  useEffect(() => releaseCamera, []);

  const stopCamera = () => {
    releaseCamera();
    setCamera('off');
  };

  const openCamera = async () => {
    setPhotoError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhotoError('This browser cannot open the camera. Upload a photo or try the classroom demo.');
      return;
    }
    const generation = ++photoGeneration.current;
    setCamera('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' }, audio: false,
      });
      const video = videoRef.current;
      // Permission can resolve after a cancellation or a page change.
      if (!video || generation !== photoGeneration.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      for (const track of stream.getVideoTracks()) {
        track.onended = () => {
          stopCamera();
          setPhotoError('The camera disconnected. Open it again or upload a photo.');
        };
      }
      video.srcObject = stream;
      await video.play();
      if (generation === photoGeneration.current) setCamera('live');
    } catch (err) {
      if (generation !== photoGeneration.current) return;
      stopCamera();
      setPhotoError(err instanceof DOMException && err.name === 'NotAllowedError'
        ? 'Camera access is blocked. Allow it in your browser or upload a photo.'
        : 'The camera could not start. Check that it is connected and available, or upload a photo.');
    }
  };

  const capture = () => {
    const video = videoRef.current;
    if (!video?.videoWidth || !video.videoHeight || video.readyState < 2) {
      setPhotoError('Wait for the camera preview, then try capturing again.');
      return;
    }
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2560 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setPhotoError('Unable to capture a photo. Please upload an image.');
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const label = `Captured ${formatDisplayTime(new Date().toISOString())}`;
    setPhoto({ dataUrl: canvas.toDataURL('image/jpeg', .87), mimeType: 'image/jpeg', label, alt: 'Your captured photo' });
    stopCamera();
    setPhotoError(null);
    onAnnounce('Photo captured for comparison. Camera stopped.');
  };

  const loadPhoto = async (file?: File) => {
    const generation = ++photoGeneration.current;
    setReading(true);
    setPhotoError(null);
    setCompareError(null);
    setResult(null);
    try {
      const image = file ? await readPhoto(file) : {
        ...await urlToDataUrl(SAMPLE_CLASSROOM_AFTER_URL),
        label: 'Classroom sample, after photo', alt: AFTER_DESCRIPTION,
      };
      if (generation !== photoGeneration.current) return;
      setPhoto(image);
      onAnnounce(`Loaded ${image.alt}`);
    } catch (err) {
      if (generation === photoGeneration.current) {
        setPhotoError(err instanceof Error ? err.message : 'Could not load the photo.');
      }
    } finally {
      if (generation === photoGeneration.current) setReading(false);
    }
  };

  const onUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void loadPhoto(file);
  };

  const toggleDemo = () => {
    stopCamera();
    setPhotoError(null);
    setDemo(!demo);
    onAnnounce(demo
      ? 'Classroom demo closed. Your previous inputs are restored.'
      : 'Classroom demo. Compare an earlier note about a blue backpack with the second classroom photo.');
  };

  const announceComparison = ({ comparison }: Comparison) => {
    onAnnounce('Comparison complete.');
    if (settings.autoSpeak) onSpeakText(`${comparison.summary} ${comparison.identityCaution}`);
  };

  const compare = async () => {
    if (comparing || reading || camera !== 'off' || (!demo && !photo)) return;
    if (previous.length < 3) {
      setCompareError('Choose a saved memory or describe the earlier observation in at least three characters.');
      document.getElementById('custom-prev-obs')?.focus();
      return;
    }
    if (result && performance.now() - completedAt.current < 60_000) {
      document.getElementById('findings-heading')?.focus();
      announceComparison(result);
      return;
    }
    const generation = ++compareGeneration.current;
    setCompareError(null);
    setResult(null);
    setComparing(true);
    try {
      const image = demo ? await urlToDataUrl(SAMPLE_CLASSROOM_AFTER_URL) : photo;
      if (!image || generation !== compareGeneration.current) return;
      const res = await compareObservation({
        memoryId: saved?.id,
        previousObservation: saved ? undefined : previous,
        currentImageBase64: image.dataUrl,
        mimeType: image.mimeType,
        focusObject: focus.trim() || undefined,
      }, settings.responseLength);
      if (generation !== compareGeneration.current) return;
      completedAt.current = performance.now();
      setResult(res);
      announceComparison(res);
    } catch (err) {
      if (generation === compareGeneration.current) {
        const detail = err instanceof Error ? err.message : 'Could not complete the comparison.';
        setCompareError(detail.includes('AICREDITS_API_KEY is not configured')
          ? 'Image comparison needs a vision API key on the server. See Settings for details.'
          : detail);
      }
    } finally {
      if (generation === compareGeneration.current) setComparing(false);
    }
  };

  return (
    <div className="memory-space">
      <div className="memory-head">
        <div>
          <h1 className="page-title">Compare observations</h1>
          <p className="page-intro">
            {demo
              ? 'Compare the sample note with the second classroom photo. Nothing is saved to your library.'
              : 'Check what changed between an earlier observation and a new photo.'}
          </p>
        </div>
        <button type="button" className="btn" onClick={toggleDemo} disabled={comparing || reading}>
          {demo ? <X aria-hidden="true" /> : <GraduationCap aria-hidden="true" />}
          {demo ? 'Exit classroom demo' : 'Classroom demo'}
        </button>
      </div>

      <fieldset className="compare-workspace" disabled={comparing} aria-busy={comparing}>
        <legend className="sr-only">Comparison inputs</legend>
        <div className="compare-columns">
          <section className="compare-source panel" aria-labelledby="previous-title">
            <h2 id="previous-title"><Clock3 aria-hidden="true" />{demo ? 'Before' : 'Earlier observation'}</h2>
            {demo ? (
              <figure>
                <img src={SAMPLE_CLASSROOM_BEFORE_URL} alt="Room 204 with a blue backpack beside the front desk." />
                <figcaption><strong>Sample note</strong> {SAMPLE_NOTE}</figcaption>
              </figure>
            ) : (
              <>
                {memories.length > 0 && (
                  <div className="memory-choice" role="group" aria-label="Earlier observation source">
                    <button type="button" aria-pressed={!custom} onClick={() => setCustom(false)}>Saved memory</button>
                    <button type="button" aria-pressed={custom} onClick={() => setCustom(true)}>Custom note</button>
                  </div>
                )}
                {saved ? (
                  <>
                    <label className="compare-label">
                      Choose a memory
                      <select
                        className="field" id="select-memory-compare" value={saved.id}
                        onChange={(e) => onSelectMemoryId(e.target.value)}
                      >
                        {memories.map((memory) => (
                          <option key={memory.id} value={memory.id}>
                            {memory.description.slice(0, 72)} ({formatDisplayTime(memory.createdAt)})
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="compare-quote">
                      <p>{saved.description}</p>
                      <p className="memory-secondary">
                        <time dateTime={saved.createdAt}>{formatDisplayTime(saved.createdAt)}</time>
                        {' · '}{formatSourceLabel(saved.source)}{' · '}{saved.provider === 'hindsight' ? 'Hindsight' : 'SQLite demo'}
                      </p>
                    </div>
                  </>
                ) : (
                  <label className="compare-label compare-note">
                    What did you notice earlier?
                    <textarea
                      id="custom-prev-obs" className="field" rows={4} maxLength={1500}
                      aria-invalid={Boolean(noteError)} aria-describedby={noteError ? 'note-error' : undefined}
                      placeholder="For example, I left my bag beside the front desk."
                      value={note} onChange={(e) => setNote(e.target.value)}
                    />
                    {noteError && <span id="note-error" role="alert" className="memory-error">{noteError}</span>}
                    <span className="memory-secondary">This note stays out of your memory library.</span>
                  </label>
                )}
              </>
            )}
          </section>

          <section className="compare-source panel" aria-labelledby="current-title">
            <h2 id="current-title"><ScanEye aria-hidden="true" />{demo ? 'After' : 'New photo'}</h2>
            {demo ? (
              <figure>
                <img src={SAMPLE_CLASSROOM_AFTER_URL} alt={AFTER_DESCRIPTION} />
                <figcaption><strong>Second photo</strong> Room 204, viewed from the classroom door.</figcaption>
              </figure>
            ) : (
              <>
                <div className="compare-view">
                  <video ref={videoRef} playsInline muted aria-label="Camera preview" hidden={camera !== 'live'} />
                  {camera === 'off' && photo && <img src={photo.dataUrl} alt={photo.alt} />}
                  {camera !== 'live' && (!photo || camera === 'starting') && (
                    <div className="compare-placeholder">
                      <ImagePlus size={32} aria-hidden="true" />
                      <p>{camera === 'starting' ? 'Waiting for camera access…' : reading ? 'Loading photo…' : 'Take a photo or upload an image'}</p>
                    </div>
                  )}
                </div>
                <p className="memory-secondary compare-caption" role="status">
                  {camera === 'live' ? 'Live preview. Capture a photo to compare.' : camera === 'starting'
                    ? 'Allow camera access in your browser.' : photo?.label ?? 'JPEG, PNG, WebP or GIF · up to 9 MB'}
                </p>
                {photoError && <p role="alert" className="memory-error">{photoError}</p>}
                <div className="compare-choices">
                  {camera !== 'off' ? (
                    <>
                      <button type="button" className="btn btn-primary" onClick={capture} disabled={camera !== 'live'}>
                        <Camera aria-hidden="true" /> Capture
                      </button>
                      <button type="button" className="btn" onClick={stopCamera}>
                        <CameraOff aria-hidden="true" />{camera === 'starting' ? 'Cancel' : 'Stop camera'}
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn" onClick={openCamera} disabled={reading}>
                        <Camera aria-hidden="true" /> Start camera
                      </button>
                      <button type="button" className="btn" onClick={() => fileInputRef.current?.click()} disabled={reading}>
                        <Upload aria-hidden="true" /> Upload image
                      </button>
                      <button type="button" className="btn btn-quiet" disabled={reading} onClick={() => void loadPhoto()}>
                        Sample after photo
                      </button>
                      <input
                        ref={fileInputRef} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif"
                        onChange={onUpload} aria-label="Upload a new image for comparison"
                      />
                    </>
                  )}
                </div>
              </>
            )}
          </section>
        </div>

        <div className="compare-run">
          <label className="compare-label">
            Object to focus on (optional)
            <input
              id="focus-object-input" className="field" type="text" maxLength={200}
              placeholder="For example, a backpack" value={focus}
              onChange={(e) => (demo ? setDemoFocus : setFocusObject)(e.target.value)}
            />
          </label>
          <button
            className="btn btn-primary" type="button" onClick={compare}
            disabled={!demo && (!photo || camera !== 'off' || reading)}
          >
            {comparing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <GitCompareArrows aria-hidden="true" />}
            {comparing ? 'Comparing…' : 'Compare now'}
          </button>
        </div>
        <p className="memory-secondary">
          {comparing ? 'Comparing the earlier observation with the photo…' :
            'The new photo takes priority. Similar objects may be different items.'}
        </p>
      </fieldset>
      {compareError && !noteError && <p ref={comparisonAlert} role="alert" className="memory-error">{compareError}</p>}
      {result && <Findings result={result} onSpeakText={onSpeakText} />}
    </div>
  );
}
