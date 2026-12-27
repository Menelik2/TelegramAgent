const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "are", "but", "for", "from", "have",
  "how", "into", "just", "like", "more", "not", "now", "only", "that", "the",
  "their", "them", "then", "there", "these", "this", "those", "with", "what",
  "when", "where", "which", "who", "will", "would", "your", "you", "can"
]);

function terms(value: string): Set<string> {
  return new Set(
    (value.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])
      .filter(token => !STOP_WORDS.has(token))
  );
}

/**
 * Keep a small always-useful baseline of owner notes, then add notes that
 * overlap with the current message. This avoids sending every saved memory
 * on every request while retaining general preferences.
 */
export function selectRelevantMemories(
  memories: string[],
  incomingText: string,
  limit = 8,
  maxChars = 2400
): string[] {
  const safeLimit = Math.max(0, Math.min(12, Math.floor(limit)));
  if (!safeLimit) return [];
  const queryTerms = terms(incomingText);
  const ranked = memories.map((memory, index) => {
    const memoryTerms = terms(memory);
    let score = 0;
    for (const token of queryTerms) if (memoryTerms.has(token)) score++;
    return { memory: memory.trim().slice(0, 400), index, score };
  }).filter(item => item.memory.length > 0);

  const relevant = ranked.filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const baseline = ranked.slice(0, Math.min(4, safeLimit));
  const selected = [...baseline];
  for (const item of relevant) {
    if (selected.length >= safeLimit) break;
    if (!selected.some(existing => existing.index === item.index)) selected.push(item);
  }

  const result: string[] = [];
  let used = 0;
  for (const item of selected) {
    const remaining = maxChars - used;
    if (remaining <= 0) break;
    const value = item.memory.slice(0, remaining);
    if (value) {
      result.push(value);
      used += value.length;
    }
  }
  return result;
}
