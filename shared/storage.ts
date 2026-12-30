// This is a persisted Hindsight bank key. A rebrand must not create an empty bank.
export const DEFAULT_BANK_ID = 'contextsight-default';

export function legacyBank(id: string) {
  return id.toLowerCase().replace(/[\s_-]/g, '').includes(DEFAULT_BANK_ID.split('-')[0]);
}

export function bankLabel(id: string): string {
  if (id === DEFAULT_BANK_ID) return 'Default memory bank';
  return legacyBank(id) ? 'Connected memory bank' : id;
}

