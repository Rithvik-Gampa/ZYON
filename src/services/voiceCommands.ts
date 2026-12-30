import { BRAND } from '../../shared/brand';
import type { GuideStep, NavSection } from '../types';

export const VOICE_INTRO_MESSAGE = BRAND.welcome;
export const VOICE_ONBOARDING_MESSAGE = VOICE_INTRO_MESSAGE;

export const HELP_COMMANDS_MESSAGE =
  'You can say: Open visual assistant, Capture an image, Describe my surroundings, Read this text, Remember this observation, Where did I last see my backpack, Open my memories, Compare with my previous observation, Open settings, Guide me, Repeat that, Go back, or Stop speaking.';

export const GUIDE_STEPS: GuideStep[] = [
  {
    id: 'camera',
    title: 'Step 1 of 8: Use the Camera',
    section: 'assistant',
    summary:
      'Choose Open Camera on Home and allow camera access for a live view. You can also upload a photo or try the classroom demo. To talk instead, use the microphone on Home.',
    voiceHint: 'Say: "Open visual assistant" or "Start camera".',
    keyboardHint: 'Tab to Open Camera on Home or Start camera in Visual Assistant. Press Enter or Space.',
  },
  {
    id: 'capture',
    title: 'Step 2 of 8: Capture an Image',
    section: 'assistant',
    summary:
      `Once the camera is ready, activate Capture Photo to freeze the current frame. ${BRAND.name} announces when the photo is captured and ready to analyze.`,
    voiceHint: 'Say: "Capture an image".',
    keyboardHint: 'Press Enter or Space on the Capture Photo button.',
  },
  {
    id: 'questions',
    title: 'Step 3 of 8: Describe & Ask Questions',
    section: 'assistant',
    summary:
      'Choose Describe Scene for a full overview of objects, furniture, and spatial layout, or ask a follow-up question by voice or keyboard.',
    voiceHint: 'Say: "Describe my surroundings".',
    keyboardHint: 'Type in the question field and press Enter to send.',
  },
  {
    id: 'read_text',
    title: 'Step 4 of 8: Read Text and Signs',
    section: 'assistant',
    summary:
      'Ask the assistant to read visible signs, whiteboards, labels, or printed text directly from your captured or uploaded photo.',
    voiceHint: 'Say: "Read this text".',
    keyboardHint: 'Select the Read Visible Text button in Visual Assistant.',
  },
  {
    id: 'save_memory',
    title: 'Step 5 of 8: Save Memories With Consent',
    section: 'assistant',
    summary:
      `${BRAND.name} never saves personal observations silently. Whenever you ask to remember something, a confirmation dialog lets you review, edit, and approve saving it.`,
    voiceHint: 'Say: "Remember this observation" or "Remember that I placed my blue backpack beside the front desk."',
    keyboardHint: 'Check the permission box in the dialog, then choose Save observation. In a live conversation, choose Yes, save.',
  },
  {
    id: 'recall_memory',
    title: 'Step 6 of 8: Recall Previous Observations',
    section: 'memory',
    summary:
      'Ask where an item was last seen from any page, or open Memory to search, edit, listen to, or delete saved entries. Every recall includes the timestamp and explains it may have changed.',
    voiceHint: 'Say: "Where did I last see my backpack?" or "Open my memories".',
    keyboardHint: 'Navigate to Memory, type in Search saved observations, or press Tab through saved rows.',
  },
  {
    id: 'compare',
    title: 'Step 7 of 8: Compare Observations',
    section: 'compare',
    summary:
      'In Compare, choose an earlier saved memory and capture or upload a current photo to check what may have changed. Current image evidence always takes priority.',
    voiceHint: 'Say: "Compare with my previous observation".',
    keyboardHint: 'Select a saved observation, choose a current image, then press Compare Now.',
  },
  {
    id: 'settings',
    title: 'Step 8 of 8: Customize Accessibility Settings',
    section: 'settings',
    summary:
      'In Settings, adjust speech rate, select a voice, switch between concise and detailed answers, change text size, turn on high contrast, reduce motion, or enable screen-reader-friendly mode.',
    voiceHint: 'Say: "Open settings", "Enable high contrast", or "Make text larger".',
    keyboardHint: 'Use Tab and Arrow keys to adjust sliders, radios, and toggles.',
  },
];

export type VoiceCommandIntent =
  | { type: 'navigate'; section: NavSection }
  | { type: 'go_back' }
  | { type: 'start_camera' }
  | { type: 'start_live_camera' }
  | { type: 'stop_camera' }
  | { type: 'what_changed' }
  | { type: 'enable_wake_word' }
  | { type: 'disable_wake_word' }
  | { type: 'capture_image' }
  | { type: 'describe_surroundings' }
  | { type: 'read_text' }
  | { type: 'find_object'; question: string }
  | { type: 'load_sample' }
  | { type: 'remember'; text?: string }
  | { type: 'search_memory'; query: string }
  | { type: 'recall'; query: string }
  | { type: 'compare' }
  | { type: 'guide_start' }
  | { type: 'guide_next' }
  | { type: 'guide_prev' }
  | { type: 'guide_repeat' }
  | { type: 'guide_stop' }
  | { type: 'onboarding_start' }
  | { type: 'onboarding_skip' }
  | { type: 'help' }
  | { type: 'repeat_last' }
  | { type: 'stop' }
  | { type: 'stop_speaking' }
  | { type: 'stop_listening' }
  | { type: 'pause_speaking' }
  | { type: 'resume_speaking' }
  | { type: 'start_conversation' }
  | { type: 'end_conversation' }
  | { type: 'continue_conversation' }
  | { type: 'confirm_yes' }
  | { type: 'confirm_no' }
  | {
      type: 'update_setting';
      patch: {
        highContrastBoost?: boolean;
        largeTextScale?: 'standard' | 'large' | 'xlarge';
        responseLength?: 'concise' | 'detailed';
        reducedMotion?: boolean;
        screenReaderMode?: boolean;
        autoSpeak?: boolean;
        speechRateDelta?: number;
      };
      announcement: string;
    }
  | { type: 'ask_question'; question: string };

// Only skip forced remote search for self-contained general questions. The
// server still checks recall phrases and matching local memories on every turn.
export function needsLiveMemory(
  intent: VoiceCommandIntent,
  history: ReadonlyArray<{ memoryRefs: readonly unknown[] }>,
): boolean {
  if (intent.type !== 'ask_question' || history.some(entry => entry.memoryRefs.length > 0)) return true;
  const question = intent.question.trim();
  if (/\b(i|me|my|mine|our|us|we|you|your|remember|recall|saved|before|earlier|previous|again|last|left|there|here|that|this|those|these|it|they|them|same|yesterday)\b/i.test(question)) return true;
  return !/^(?:what(?:'s| is| are)|when (?:was|were|did)|who (?:is|was)|why|how|explain|define|calculate|convert|translate)\b/i.test(question);
}

export function parseVoiceCommand(
  rawInput: string,
  context?: { guideActive?: boolean; awaitingConfirmation?: boolean },
): VoiceCommandIntent {
  const cleaned = rawInput.trim();
  const lower = cleaned.toLowerCase().replace(/[.,!?]+$/g, '').trim();

  // Spoken confirmation while waiting for explicit memory-save consent
  if (context?.awaitingConfirmation) {
    if (/^(yes|yes please|yeah|yep|sure|save it|save that|confirm|go ahead|ok save|okay save|please save)$/.test(lower)) {
      return { type: 'confirm_yes' };
    }
    if (/^(no|no thanks|nope|cancel|don'?t save|never mind|nevermind|skip|stop)$/.test(lower)) {
      return { type: 'confirm_no' };
    }
  }

  // Wake-word standby controls
  if (/\b(disable|turn off|stop|pause)\s+(?:the\s+)?wake[- ]?word\b/.test(lower)) {
    return { type: 'disable_wake_word' };
  }
  if (/\b(enable|turn on|start|activate)\s+(?:the\s+)?wake[- ]?word\b/.test(lower)) {
    return { type: 'enable_wake_word' };
  }

  // Live conversation session controls
  if (/^(?:please\s+)?stop(?:\s+please)?$/.test(lower)) return { type: 'stop' };
  if (/^(end session|end conversation|stop conversation|stop session|hang up|exit conversation|close conversation|goodbye|bye|end voice session|end live voice)$/.test(lower)) {
    return { type: 'end_conversation' };
  }
  if (/^(start conversation|start live voice|open live voice|live conversation|talk with me|chat with me)$/.test(lower)) {
    return { type: 'start_conversation' };
  }
  if (/^(continue|go on|keep going|carry on)$/.test(lower)) {
    return { type: 'continue_conversation' };
  }

  // Microphone listening stop commands
  if (/^(stop listening|turn off microphone|turn off mic|stop microphone|stop mic|cancel listening|disable microphone)$/.test(lower)) {
    return { type: 'stop_listening' };
  }

  // Speech playback controls
  if (/^(stop speaking|be quiet|silence|shut up|stop talking|cancel speech|mute|stop reading)$/.test(lower)) {
    return { type: 'stop_speaking' };
  }
  if (/^(pause|pause speaking|pause reading|hold on)$/.test(lower)) {
    return { type: 'pause_speaking' };
  }
  if (/^(resume|resume speaking|continue speaking|continue reading|keep reading)$/.test(lower)) {
    return { type: 'resume_speaking' };
  }
  if (/^(repeat|repeat that|say that again|say it again|what did you say|read that again)$/.test(lower)) {
    return context?.guideActive ? { type: 'guide_repeat' } : { type: 'repeat_last' };
  }

  // Guide Me mode controls (highest priority when active)
  if (context?.guideActive) {
    if (/^(next|next step|continue|forward)$/.test(lower)) return { type: 'guide_next' };
    if (/^(previous|previous step|back step|prior|go back a step)$/.test(lower)) return { type: 'guide_prev' };
    if (/^(stop guide|exit guide|close guide|end guide|skip guide|cancel guide)$/.test(lower)) {
      return { type: 'guide_stop' };
    }
  }
  if (/\b(guide me|walk me through|tutorial|how do i use this|tour the app)\b/.test(lower)) {
    return { type: 'guide_start' };
  }
  if (/^(stop guide|exit guide|close guide|end guide)$/.test(lower)) {
    return { type: 'guide_stop' };
  }
  if (/^(skip onboarding|skip intro|skip welcome)$/.test(lower)) {
    return { type: 'onboarding_skip' };
  }
  if (/\b(repeat onboarding|start onboarding|replay welcome|introduce yourself)\b/.test(lower)) {
    return { type: 'onboarding_start' };
  }
  if (/^(help|help me|what can i say|voice commands|commands)$/.test(lower)) {
    return { type: 'help' };
  }

  // Navigation
  if (/^(go back|back|previous page|return)$/.test(lower)) {
    return { type: 'go_back' };
  }
  if (/\b(open|go to|show)\s+(the\s+)?(dashboard|home|main page|overview)\b/.test(lower) || lower === 'home') {
    return { type: 'navigate', section: 'dashboard' };
  }
  if (/\b(open|go to|show|start)\s+(the\s+)?(visual assistant|camera view|assistant)\b/.test(lower)) {
    return { type: 'navigate', section: 'assistant' };
  }
  if (/\b(open|go to|show)\s+(the\s+)?(settings|preferences|accessibility settings)\b/.test(lower)) {
    return { type: 'navigate', section: 'settings' };
  }

  // Memory search command (works seamlessly after TalkBack navigates to Memory)
  const searchMatch = /^(?:search|find|filter)(?:\s+my)?\s+(?:memor(?:y|ies)|observations?)\s+(?:for\s+)?(.+)$/i.exec(cleaned);
  if (searchMatch && searchMatch[1]) {
    return { type: 'search_memory', query: searchMatch[1].replace(/[.,!?]+$/g, '').trim() };
  }

  if (/\b(open|go to|show|view)\s+(my\s+)?(memor(?:y|ies)|saved observations|memory library|history)\b/.test(lower)) {
    return { type: 'navigate', section: 'memory' };
  }

  // Live change question vs explicit saved-memory comparison
  if (/\b(has anything changed|have things changed|did anything change|what has changed|what changed|any changes)\b/.test(lower)) {
    return { type: 'what_changed' };
  }
  if (/\b(compare|check changes)\b/.test(lower)) {
    return { type: 'compare' };
  }

  // Visual / camera actions
  if (/\b(stop|turn off|close|disable)\s+(the\s+)?(live\s+)?(camera|video|live understanding|live view)\b/.test(lower)) {
    return { type: 'stop_camera' };
  }
  if (/\b(start|open|turn on|enable)\s+(the\s+)?live\s+(camera|understanding|vision|view)\b/.test(lower)) {
    return { type: 'start_live_camera' };
  }
  if (/\b(start|open|turn on|enable)\s+((?:the|my)\s+)?camera\b/.test(lower)) {
    return { type: 'start_camera' };
  }
  if (/\b(load|open|try)\s+(the\s+)?(sample|classroom sample|example|demo image)\b/.test(lower)) {
    return { type: 'load_sample' };
  }
if (
  /\b(capture|take|snap|click)\s+(?:me\s+)?(?:(?:an?|the|a)\s+)?(?:photo|picture|image|frame|shot)\b/.test(lower) ||
  /\b(?:can you|could you|please)\s+(?:take|capture|click)\s+(?:a\s+)?(?:photo|picture|image)\b/.test(lower)
) {
  return { type: 'capture_image' };
}
  if (/\b(read\s+(this|the|that|visible)?\s*(text|sign|signs|whiteboard|board|labels?|documents?|page|words)|what does (this|that|it|the board|the sign) say)\b/.test(lower)) {
    return { type: 'read_text' };
  }
  if (/\b(describe\s+(my\s+|this\s+|the\s+)?(surroundings|room|scene|view|image|photo)|what('?s| is)\s+(in front of me|around me|here|there)|what do you see)\b/.test(lower)) {
    return { type: 'describe_surroundings' };
  }

  if (/^(?:please )?(?:find|locate|look for|help me find|can you (?:see|find))\s+.+/.test(lower)) {
    return { type: 'find_object', question: cleaned };
  }

  // Save / remember
  if (/^(remember this|remember this observation|save this|save this observation|save observation)$/.test(lower)) {
    return { type: 'remember' };
  }
  if (/^(?:please\s+)?(?:remember|note|save)(?:\s+that)?\s+.+/i.test(cleaned)) {
    return { type: 'remember', text: cleaned };
  }

  // Accessibility settings via voice
  if (/\b(turn on|enable)\s+(high[- ]?contrast|stronger contrast)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { highContrastBoost: true },
      announcement: 'High-contrast mode is now turned on.',
    };
  }
  if (/\b(turn off|disable)\s+(high[- ]?contrast|stronger contrast)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { highContrastBoost: false },
      announcement: 'High-contrast mode is now turned off.',
    };
  }
  if (/\b(extra large text|largest text|maximum text)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { largeTextScale: 'xlarge' },
      announcement: 'Text size is now set to extra large.',
    };
  }
  if (/\b(larger text|make text larger|big text|large text)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { largeTextScale: 'large' },
      announcement: 'Text size is now set to large.',
    };
  }
  if (/\b(standard text|normal text|default text size|smaller text)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { largeTextScale: 'standard' },
      announcement: 'Text size is now set to standard.',
    };
  }
  if (/\b(concise|short)\s+(responses|answers|mode)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { responseLength: 'concise' },
      announcement: 'Responses are now set to concise.',
    };
  }
  if (/\b(detailed|full|long)\s+(responses|answers|mode)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { responseLength: 'detailed' },
      announcement: 'Responses are now set to detailed.',
    };
  }
  if (/\b(turn on|enable)\s+reduced motion\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { reducedMotion: true },
      announcement: 'Reduced motion is now turned on.',
    };
  }
  if (/\b(turn off|disable)\s+reduced motion\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { reducedMotion: false },
      announcement: 'Reduced motion is now turned off.',
    };
  }
  if (/\b(turn on|enable)\s+(screen[- ]?reader mode|talkback mode|voiceover mode)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { screenReaderMode: true },
      announcement: 'Screen-reader-friendly mode enabled. Duplicate automatic speech is reduced.',
    };
  }
  if (/\b(turn off|disable)\s+(screen[- ]?reader mode|talkback mode|voiceover mode)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { screenReaderMode: false },
      announcement: 'Screen-reader-friendly mode turned off. Automatic spoken announcements are active.',
    };
  }
  if (/\b(speak faster|faster speech|speed up)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { speechRateDelta: 0.15 },
      announcement: 'Speaking speed increased.',
    };
  }
  if (/\b(speak slower|slower speech|slow down)\b/.test(lower)) {
    return {
      type: 'update_setting',
      patch: { speechRateDelta: -0.15 },
      announcement: 'Speaking speed decreased.',
    };
  }

  // Recall queries
  if (
    /\b(where\s+(?:did|is|are|was|were|have)\b|last\s+(?:seen|left|placed|put|saw|remember)|what did i save|recall\b)/i.test(
      cleaned,
    )
  ) {
    return { type: 'recall', query: cleaned };
  }

  return { type: 'ask_question', question: cleaned };
}
