export const languages = ['en-IN', 'hi-IN', 'te-IN'] as const;
export type VoiceLanguage = typeof languages[number];
export const speakers = {
  'en-IN': { simran_en_customer: 'Simran · Conversational', shubh_enhi_ads: 'Shubh · Expressive' },
  'hi-IN': { aparna_hi_customer: 'Aparna · Conversational', shubh_hi_customer: 'Shubh · Conversational' },
  'te-IN': { ishita: 'Ishita · Bulbul v3', shubh: 'Shubh · Bulbul v3' },
};
export interface SpeechPreferences {
  speechProvider: 'sarvam' | 'browser';
  speechVolume: number;
  sarvamLanguage: VoiceLanguage;
  sarvamSpeaker: string;
  sarvamRate: number;
}
export const speechDefaults: SpeechPreferences = {
  speechProvider: 'sarvam', speechVolume: 1, sarvamLanguage: 'en-IN',
  sarvamSpeaker: 'simran_en_customer', sarvamRate: 1,
};

export function firstSpeaker(language: VoiceLanguage) {
  return Object.keys(speakers[language])[0];
}

export function validSpeaker(language: VoiceLanguage, speaker: string, configured?: SpeechPreferences) {
  return Object.hasOwn(speakers[language], speaker) ||
    (configured?.sarvamLanguage === language && configured.sarvamSpeaker === speaker);
}
