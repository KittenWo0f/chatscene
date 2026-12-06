export interface SkinCatalog {
  /** Скин по умолчанию для не выбравших (детерминированно по хэшу). */
  defaults: readonly string[];
  /** Публичные скины, доступные для выбора. */
  selectable: readonly string[];
  /** Закрытые скины. */
  private: readonly string[];
  bot: string;
}

/** Скины, которые пользователь может выбрать. Закрытые — только админу или при выдаче прав. */
export function selectableFor(cat: SkinCatalog, granted: readonly string[], isAdmin: boolean): string[] {
  const priv = isAdmin ? cat.private : cat.private.filter((s) => granted.includes(s));
  return [...new Set([...cat.selectable, ...priv])];
}

export function canUseSkin(cat: SkinCatalog, skin: string, granted: readonly string[], isAdmin: boolean): boolean {
  return selectableFor(cat, granted, isAdmin).includes(skin);
}

/** Все скины каталога (для админа): публичные, закрытые, по умолчанию и скин ботов. */
export function allSkins(cat: SkinCatalog): string[] {
  return [...new Set([...cat.defaults, ...cat.selectable, ...cat.private, cat.bot])];
}

/** Применяет список динамически скрытых из общего доступа скинов к каталогу. */
export function effectiveCatalog(cat: SkinCatalog, hiddenSkins: readonly string[]): SkinCatalog {
  if (hiddenSkins.length === 0) return cat;
  const hidden = new Set(hiddenSkins);
  return {
    defaults: cat.defaults,
    selectable: cat.selectable.filter((s) => !hidden.has(s)),
    private: [...new Set([...cat.private, ...hiddenSkins.filter((s) => s !== cat.bot)])],
    bot: cat.bot,
  };
}
