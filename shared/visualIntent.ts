// A request for a location is not itself a fact to store.
export function needsVisualMemory(question: string) {
  return /^(?:(?:please|can you|could you)\s+)?(?:remember|save|note)\s+(?:where\b|the location of\b)/i.test(question.trim());
}
