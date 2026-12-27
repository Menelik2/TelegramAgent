const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "are", "but", "for", "from", "have",
  "how", "into", "just", "like", "more", "not", "now", "only", "that", "the",
  "their", "them", "then", "there", "these", "this", "those", "with", "what",
  "when", "where", "which", "who", "will", "would", "your", "you", "can"
]);

function terms(value: string): Set<string> {
  return new Set(
    (value.toLocaleLowerCase().match(/[\\p{L}\\p{N}]{2,}/gu) || [])
      .filter(token => !STOP_WORDS.has(token))
  );
}

/** Select a small baseline plus memories relevant to the latest message. */
export function selectRelevantMemories(
  memories: string[],
  incomingText: string,
  limit = 8,
  maxChars = 2400
): string[] {
  const safeLimit = Math.max(0, Math.min(12, Math.floor(limit)));
  const safeMaxChars = Math.max(0, Math.floor(maxChars));
  if (!safeLimit || !safeMaxChars) return [];
  const queryTerms = terms(incomingText);
  const ranked = memories.map((memory, index) => {
    const memoryTerms = terms(memory);
    let score = 0;
    for (const token of queryTerms) if (memoryTerms.has(token)) score++;
    return { memory: memory.trim().slice(0, 400), index, score };
  }).filter(item => item.memory.length > 0);
  const relevant = ranked.filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const selected = ranked.slice(0, Math.min(4, safeLimit));
  for (const item of relevant) {
    if (selected.length >= safeLimit) break;
    if (!selected.some(existing => existing.index === item.index)) selected.push(item);
  }
  const result: string[] = [];
  let used = 0;
  for (const item of selected) {
    const separatorLength = result.length > 0 ? 1 : 0;
    const remaining = safeMaxChars - used - separatorLength;
    if (remaining <= 0) break;
    const value = item.memory.slice(0, remaining);
    if (value) {
      result.push(value);
      used += separatorLength + value.length;
    }
  }
  return result;
}
