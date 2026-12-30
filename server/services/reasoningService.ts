import { BRAND } from '../../shared/brand.ts';
import type { MemoryCategory, MemoryRecord, SuggestedMemory } from '../models/schemas.ts';

export function formatReadableTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

const RETAIN_PATTERNS = [
  /^remember(?:\s+that)?\s+(.+)$/i,
  /^please\s+remember(?:\s+that)?\s+(.+)$/i,
  /^save(?:\s+this|\s+that)?(?:\s+observation)?[:\s]+(.+)$/i,
  /^note(?:\s+that)?\s+(.+)$/i,
  /^keep\s+in\s+mind(?:\s+that)?\s+(.+)$/i,
  /^don'?t\s+forget(?:\s+that)?\s+(.+)$/i,
  /^(?:can|could)\s+you\s+remember(?:\s+that)?\s+(.+)$/i,
];

const RECALL_PATTERNS = [
  /\bwhere\s+(?:did|is|are|was|were|have)\b/i,
  /\blast\s+(?:time|seen|left|placed|put|saw|remember)/i,
  /\bdo\s+you\s+remember\b/i,
  /\bwhat\s+did\s+i\s+(?:tell|say|save|ask\s+you\s+to\s+remember)/i,
  /\bwhen\s+did\s+i\s+(?:leave|put|place|save)/i,
  /\bremind\s+me\s+where\b/i,
  /\bprevious(?:ly)?\s+(?:observation|memory|note|location)/i,
];

function inferCategory(text: string): MemoryCategory {
  const lower = text.toLowerCase();
  if (/\b(backpack|bag|keys|wallet|glasses|phone|bottle|umbrella|jacket|coat|cane|book|laptop|notebook|purse)\b/.test(lower)) {
    return 'belongings';
  }
  if (/\b(sign|whiteboard|board|label|room\s+\d+|door|poster|schedule|menu|notice)\b/.test(lower)) {
    return 'signage';
  }
  if (/\b(caution|step|stairs|wet|obstacle|exit|hazard|ramp|edge)\b/.test(lower)) {
    return 'safety_note';
  }
  if (/\b(desk|chair|table|window|shelf|cabinet|hallway|entrance|front|row|sofa|couch|bed)\b/.test(lower)) {
    return 'room_layout';
  }
  return 'general';
}

function inferObjectAndLocation(text: string): { objectLabel: string | null; locationHint: string | null } {
  const locMatch = /\b(?:beside|next\s+to|near|on|under|behind|in\s+front\s+of|at|by|inside)\s+(?:the\s+|a\s+|my\s+)?([^.,;!?]{2,50})/i.exec(
    text,
  );
  const locationHint = locMatch ? locMatch[0].trim() : null;

  const objMatch = /\b((?:blue|red|green|black|white|brown|gray|grey|yellow|orange|purple|pink|small|large|wooden|metal|canvas|leather)?\s*(?:backpack|bag|keys|wallet|glasses|phone|water\s+bottle|bottle|umbrella|jacket|coat|white\s+cane|cane|book|laptop|notebook|purse|headphones|mug|cup))\b/i.exec(
    text,
  );
  const objectLabel = objMatch ? objMatch[1].trim() : null;

  return { objectLabel, locationHint };
}

// Deterministic identity replies also work without a network or any stored memories.
export function identityAnswer(question: string): string | null {
  const q = question.normalize('NFKC').toLowerCase().replace(/’/g, "'")
    .replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').trimEnd();
  if (/^(?:what is|what's|whats) your name$/.test(q)) return BRAND.nameAnswer;
  if (q === 'who are you') return BRAND.identityAnswer;
  return null;
}

export function detectRetainIntent(question: string): SuggestedMemory | null {
  const trimmed = question.trim();
  for (const pattern of RETAIN_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match && match[1]) {
      const cleaned = match[1].trim().replace(/[.!?]+$/, '');
      if (cleaned.length < 4) continue;
      const capitalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1) + '.';
      const { objectLabel, locationHint } = inferObjectAndLocation(cleaned);
      return {
        description: capitalized,
        category: inferCategory(cleaned),
        source: 'user_confirmed',
        objectLabel,
        locationHint,
        reason: BRAND.confirmMemory,
      };
    }
  }
  return null;
}

export function isRecallQuestion(question: string): boolean {
  return RECALL_PATTERNS.some((p) => p.test(question));
}

export function buildMemoryContextForPrompt(memories: MemoryRecord[]): string {
  if (memories.length === 0) return '';
  return memories
    .map((m, idx) => {
      const ts = formatReadableTimestamp(m.createdAt);
      const sourceLabel = m.source === 'user_confirmed' ? 'user-confirmed' : 'AI-observed';
      const providerLabel = m.provider === 'hindsight' ? 'Hindsight' : 'SQLite demo memory';
      return `${idx + 1}. "${m.description}" — recorded ${ts} (${sourceLabel}, stored in ${providerLabel}).`;
    })
    .join('\n');
}

export function synthesizeDirectMemoryAnswer(
  question: string,
  topMemory: MemoryRecord,
  mode: 'hindsight' | 'demo',
): string {
  const formattedTime = formatReadableTimestamp(topMemory.createdAt);
  const rawDesc = topMemory.description.replace(/[.!?]+$/, '').trim();
  let normalizedDesc = rawDesc;
  if (/^I\s+/i.test(rawDesc)) {
    normalizedDesc = rawDesc
      .replace(/^I\s+/i, 'you ')
      .replace(/\bmy\b/gi, 'your')
      .replace(/\bmine\b/gi, 'yours');
  } else if (/^I'/i.test(rawDesc)) {
    normalizedDesc = rawDesc
      .replace(/^I've\b/i, 'you have')
      .replace(/^I'm\b/i, 'you are')
      .replace(/\bmy\b/gi, 'your');
  } else {
    normalizedDesc = rawDesc.charAt(0).toLowerCase() + rawDesc.slice(1);
  }

  return `Your observation from ${formattedTime} says ${normalizedDesc}. I cannot confirm it's still there. Would you like to check with the camera?`;
}

export function synthesizeNoMemoryAnswer(query: string, mode: 'hindsight' | 'demo'): string {
  return 'I do not have a saved observation that matches. You can show me with the camera or tell me where you left it.';
}
