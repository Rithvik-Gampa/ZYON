import { BRAND } from '../../shared/brand';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft, ArrowRight, BookOpen, Camera, CircleHelp, Columns2, GraduationCap, House,
  Layers3, Menu, Settings, Volume2, X,
} from 'lucide-react';
import { formatDisplayTime, type MemoryRecord, type NavSection } from '../types';
import './shell.css';

interface AppShellProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  canGoBack: boolean;
  onGoBack: () => void;
  onGuide: () => void;
  onDemo: () => void;
  recent?: MemoryRecord;
  onRead: (text: string, options?: {force?:boolean}) => void;
  status: string;
  covered: boolean;
  politeAnnouncement: string;
  assertiveAnnouncement: string;
  bottomBar: ReactNode;
  children: ReactNode;
}

const routes = [
  { id:'dashboard', label:'Home', Icon:House },
  { id:'assistant', label:'Visual Assistant', Icon:Camera },
  { id:'memory', label:'Memory', Icon:Layers3 },
  { id:'compare', label:'Compare', Icon:Columns2 },
  { id:'settings', label:'Settings', Icon:Settings },
] as const;

export function AppShell({
  activeSection, onNavigate, canGoBack, onGoBack, status, recent, onRead,
  onGuide, onDemo, covered, politeAnnouncement, assertiveAnnouncement, bottomBar, children,
}: AppShellProps) {
  const main = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  
  const [expanded, setExpanded] = useState(false);
  const lastPage = useRef(activeSection);
  const home = activeSection === 'dashboard';

  useLayoutEffect(() => {
    // A voice shortcut can open live conversation while this dialog owns focus.
    // Release the native modal so the live controls are reachable.
    if (covered) menu.current?.close();
    if (lastPage.current === activeSection) return;
    lastPage.current = activeSection;
    menu.current?.close();
    window.scrollTo({top:0, behavior:'instant'});
    const title = main.current?.querySelector('h1');
    const target = title ?? main.current;
    if (target && !covered) {
      target.tabIndex = -1;
      target.focus({preventScroll:true});
    }
  }, [activeSection, covered]);

  function run(action: () => void) {
    menu.current?.close();
    action();
  }

  function link({id, Icon, label}: (typeof routes)[number]) {
    return <button type="button" key={id} onClick={() => run(() => onNavigate(id))}
      aria-current={activeSection === id ? 'page' : undefined}>
      <Icon size={19} aria-hidden="true" />
      {label}
    </button>;
  }

  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{politeAnnouncement}</div>
      <div role="alert" aria-live="assertive" aria-atomic="true" className="sr-only">{assertiveAnnouncement}</div>
      <div className={'shell ' + (home ? 'shell-home' : 'shell-inner') + (covered ? ' shell-away' : '')}
        inert={covered} aria-hidden={covered || undefined}>
        <a href="#main-content" className="skip-nav">Skip to main content</a>
        <header className="shell-header">
          <button className="brand" type="button" aria-label={`${BRAND.name} home`} onClick={() => onNavigate('dashboard')}>
            <img src="/zyon.svg" alt="" width="42" height="42" />
            <span>{BRAND.wordmark}</span>
          </button>
          <nav className="shell-nav" aria-label="Main navigation">
            {routes.filter(r => r.id !== 'dashboard' && (r.id !== 'assistant' || !home)).map(link)}
          </nav>
          <button className="shell-menu" type="button" aria-expanded={expanded}
            aria-controls="navigation-dialog"
            aria-label={'Open navigation menu. ' + status} aria-haspopup="dialog" title={'Menu · ' + status}
            onClick={() => { setExpanded(true); menu.current?.showModal(); }}>
            <Menu size={21} aria-hidden="true" />
            <span className="connection" data-connected={status==='Connected'} aria-hidden="true" />
          </button>
        </header>

        <dialog ref={menu} id="navigation-dialog" aria-labelledby="menu-title" className="shell-drawer"
          onClose={() => setExpanded(false)} onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
          <div className="drawer-content">
            <div className="drawer-heading">
              <h2 id="menu-title">Navigation</h2>
              <button type="button" className="icon-btn" aria-label="Close navigation menu" onClick={() => menu.current?.close()}><X aria-hidden="true" /></button>
            </div>
            <nav aria-label="All sections">{routes.map(link)}</nav>
            <div className="drawer-more">
              <button type="button" onClick={() => run(onGuide)}><CircleHelp size={19} aria-hidden="true" />Guide me</button>
              <button type="button" onClick={() => run(onDemo)}><GraduationCap size={20} aria-hidden="true" />Try classroom demo</button>
            </div>
            {recent && <div className="drawer-memory">
              <h3><BookOpen size={18} aria-hidden="true" />Recent memory</h3>
              <time dateTime={recent.createdAt}>{formatDisplayTime(recent.createdAt)}</time>
              <p>{recent.description}</p>
              <button type="button" className="btn" onClick={() => onRead('Previously saved. ' + recent.description, {force:true})}>
                <Volume2 aria-hidden="true" />Read memory
              </button>
            </div>}
            <button className="drawer-status" type="button" aria-label={status + '. Open settings'} onClick={() => run(() => onNavigate('settings'))}>
              <span className="connection" data-connected={status==='Connected'} aria-hidden="true" />
              {status}<ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </dialog>

        {!home && <div className="section-tools">
          {canGoBack &&
            <button type="button" className="shell-back" aria-label="Go back to previous section" onClick={onGoBack}>
              <ArrowLeft size={18} aria-hidden="true" />Back
            </button>}
          {bottomBar}
        </div>}
        <main id="main-content" ref={main} tabIndex={-1}>
          {children}
        </main>
        {home && <footer className="shell-footer">
          <div className="home-shortcuts">
            <button type="button" onClick={onGuide} aria-haspopup="dialog"><CircleHelp size={18} aria-hidden="true" />Guide me</button>
            <button type="button" onClick={onDemo} aria-label="Try classroom demo">
              <GraduationCap size={20} aria-hidden="true" /><span>Try classroom demo</span>
            </button>
          </div>
          {bottomBar}
        </footer>}
      </div>
    </>
  );
}
