/** Spoken copy is kept separate from the visual wordmark. */
const name = 'Zyon';
const wakePhrase = `Hey ${name}`;
const purpose = `I'm ${name}. I'm a virtual assistant for people who are blind or visually impaired. I can help you find objects, remember where you left things, read labels and documents, and describe your surroundings.`;
const introduction = `Hi, ${purpose}`;
const welcomeChoices = "Say 'Open camera' for assistance, or say 'Stop' to stop me.";

export const BRAND = {
  name,
  wordmark: 'ZYON',
  assistantName: name,
  slug: 'zyon',
  pronunciation: 'Zai-on',
  wakePhrase,
  wakeResponse: "Yes, I'm listening.",
  tagline: 'See. Remember. Understand.',
  introduction,
  returningIntroduction: `Welcome back! ${purpose}`,
  welcomeChoices,
  welcome: `${introduction} ${welcomeChoices}`,
  returning: `Welcome back! I'm ${name}. What can I help you with today?`,
  camera: 'Let me take a look.',
  confirmMemory: 'Would you like me to remember this?',
  saved: "Got it. I've saved that for you.",
  uncertain: "I'm not quite sure. Could you show me another angle?",
  nameAnswer: `I'm ${name}, your personal visual assistant.`,
  identityAnswer: `I'm ${name}, your personal visual assistant. I can help you understand your surroundings, find objects, read text and remember where you left your belongings.`,
  standby: `Listening for ${wakePhrase}`,
  listening: `${name} is listening`,
  thinking: `${name} is thinking`,
  speaking: `${name} is speaking`,
  paused: 'Microphone paused',
  cameraActive: 'Camera active',
} as const;

