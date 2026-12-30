import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, Compass, Keyboard, Mic, Volume2, X } from 'lucide-react';
import type { GuideStep } from '../types';
import './guided-dialogs.css';

interface GuideMePanelProps {
  steps: GuideStep[];
  currentIndex: number;
  onNext: () => void;
  onPrev: () => void;
  onRepeat: () => void;
  onOpenSection: () => void;
  onStop: () => void;
}

const destinations = {
  dashboard: 'Open home', assistant: 'Open visual assistant', memory: 'Open memory',
  compare: 'Open compare', settings: 'Open settings',
};

export function GuideMePanel({
  steps, currentIndex, onNext, onPrev, onRepeat, onOpenSection, onStop,
}: GuideMePanelProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = steps[currentIndex] ?? steps[0];
  const isFirst = currentIndex <= 0;
  const isLast = currentIndex >= steps.length - 1;

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  useLayoutEffect(() => {
    dialog.current?.scrollTo({ top: 0, behavior: 'instant' });
    heading.current?.focus({ preventScroll: true });
  }, [currentIndex]);

  const handleKeys = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') event.stopPropagation();
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      if (event.key === 'ArrowRight' && !isLast) onNext();
      if (event.key === 'ArrowLeft' && !isFirst) onPrev();
    } else if (event.key === 'Tab') {
      event.stopPropagation();
      const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && (event.target === first || event.target === heading.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && event.target === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <dialog ref={dialog} className="guided-dialog tour-dialog" aria-modal="true"
      aria-labelledby="guide-me-heading" aria-describedby="guide-me-summary" onKeyDown={handleKeys}
      onCancel={event => { event.preventDefault(); onStop(); }}>
      <div className="guided-heading">
        <p className="eyebrow">
          <Compass size={17} aria-hidden="true" /> Guide Me
          <span className="tour-step" aria-hidden="true">{currentIndex + 1} / {steps.length}</span>
        </p>
        <button className="icon-btn" type="button" onClick={onStop} aria-label="Stop guide and close">
          <X size={21} aria-hidden="true" />
        </button>
      </div>
      <div className="tour-progress" aria-hidden="true">
        {steps.map((item, index) => <span key={item.id} data-complete={index <= currentIndex} />)}
      </div>

      <div key={step.id} className="tour-content">
        <h2 id="guide-me-heading" ref={heading} tabIndex={-1} aria-describedby="guide-me-summary">
          <span className="sr-only">Step {currentIndex + 1} of {steps.length}. </span>
          {step.title.replace(/^Step \d+ of \d+:\s*/i, '')}
        </h2>
        <p id="guide-me-summary">{step.summary}</p>
        <dl className="tour-hints">
          <div>
            <dt><Mic size={18} aria-hidden="true" />Voice command</dt>
            <dd>{step.voiceHint}</dd>
          </div>
          <div>
            <dt><Keyboard size={18} aria-hidden="true" />Keyboard & screen reader</dt>
            <dd>{step.keyboardHint}</dd>
          </div>
        </dl>
        <button type="button" className="btn btn-quiet tour-link" onClick={onOpenSection}>
          {destinations[step.section]} <ArrowRight aria-hidden="true" size={17} />
        </button>
      </div>

      <p className="guided-note">
        Say “next”, “previous”, “repeat” or “stop guide”. Use the left and right arrows to change steps, or Escape to close.
      </p>
      <div className="guided-footer">
        <button type="button" className="btn" onClick={onPrev} aria-label="Previous guide step" disabled={isFirst}>
          <ArrowLeft size={18} aria-hidden="true" /> Previous
        </button>
        <button type="button" className="btn btn-quiet" onClick={onRepeat} aria-label="Repeat current guide step aloud">
          <Volume2 size={18} aria-hidden="true" /> Repeat
        </button>
        {isLast ? (
          <button type="button" className="btn btn-primary" onClick={onStop}>Finish guide</button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={onNext} aria-label="Next guide step">
            Next <ArrowRight size={18} aria-hidden="true" />
          </button>
        )}
      </div>
    </dialog>
  );
}
