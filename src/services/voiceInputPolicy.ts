import { BRAND } from '../../shared/brand';

const wakePattern = /(?:hey|hi|hello|ok(?:ay)?)[\s,!.?…–—-]+(?:zyon|zion|zyan|ziyon|zai[\s-]+on|zy[\s-]+on|zaion)(?=$|[\s,.!?;:…–—-])/iu;
export const wakePrefix = new RegExp('^' + wakePattern.source + '[\\s,.!?;:…–—-]*', 'iu');

// A quoted command in a readout (including OCR) must never wake the app.
export function canListenDuring(text: string) {
  return !wakePattern.test(text.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' '));
}

export function recognitionLanguage(
  locales: readonly string[] = typeof navigator === 'undefined' ? [] :
    [navigator.language, ...(navigator.languages ?? [])].filter(Boolean),
): 'en-IN' | 'en-US' {
  // Use the browser's region, including Indian regional-language installations.
  const preference = locales.find(locale => /(?:^en[-_]|[-_]IN$)/i.test(locale));
  return preference && /[-_]IN$/i.test(preference) ? 'en-IN' : 'en-US';
}

export function spokenText(text: string, voiceName = ''): string {
  // David reads the hyphenated spelling as "Zay-on". Its dictionary entry
  // for Zion produces the intended "Zai-on" without changing visible text.
  const pronunciation = /^Microsoft David\b/i.test(voiceName) ? 'Zion' : BRAND.pronunciation;
  return text.replace(/\bzyon\b/gi, pronunciation);
}

// Stop standby before reading a wake phrase or starting a one-shot command. Ignoring
// just the callback while speaking would allow late recognition of speaker echo.
type Listener = (blocked: boolean) => void;
const listeners = new Set<Listener>();
let blocks = 0;
export const wakeBlocked = () => blocks > 0;

export function observeWakeBlock(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function suspendStandby() {
  if (++blocks === 1) listeners.forEach(listener => listener(true));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--blocks === 0) listeners.forEach(listener => listener(false));
  };
}

