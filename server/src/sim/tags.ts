/** Логины, упомянутые через @login (без учёта регистра, без дубликатов). */
export function extractMentions(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?<![\w@])@(\w{1,25})/g)) {
    found.add(m[1]!.toLowerCase());
  }
  return [...found];
}

export interface TagInput {
  authorId: string;
  text: string;
  /** Логин автора сообщения, на которое отвечают (IRC reply-parent). */
  replyToLogin?: string | null;
}

/**
 * Определяет id персонажей, которых «тегнул» автор: @упоминания и reply.
 * `loginIndex` содержит только тех, кто сейчас на сцене (логин в нижнем регистре → id).
 */
export function resolveTagTargets(input: TagInput, loginIndex: ReadonlyMap<string, string>): string[] {
  const logins = extractMentions(input.text);
  if (input.replyToLogin) logins.push(input.replyToLogin.toLowerCase());
  const ids = new Set<string>();
  for (const login of logins) {
    const id = loginIndex.get(login);
    if (id !== undefined && id !== input.authorId) ids.add(id);
  }
  return [...ids];
}
