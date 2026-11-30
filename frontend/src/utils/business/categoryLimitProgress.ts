/**
 * Progresso de gasto vs. limite de categoria (DEV-188 / RN-X09).
 * Funções puras — sem I/O.
 */

export type CategoryLimitProgress = {
  hasLimit: boolean;
  limit: number | null;
  spent: number;
  /** spent / limit quando hasLimit; senão 0 */
  ratio: number;
  remaining: number | null;
  over: boolean;
  /** Quanto passou do limite (0 se não estourou) */
  overAmount: number;
};

export function normalizeExpenseCategoryLimits(
  raw: unknown
): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const name = key.trim();
    const num = typeof value === 'number' ? value : Number(value);
    if (!name || !Number.isFinite(num) || num <= 0) continue;
    out[name] = num;
  }
  return out;
}

export function renameCategoryLimitKey(
  limits: Record<string, number>,
  oldCategory: string,
  newCategory: string
): Record<string, number> {
  if (!(oldCategory in limits)) return limits;
  const next = { ...limits };
  const value = next[oldCategory];
  delete next[oldCategory];
  next[newCategory] = value;
  return next;
}

/** Mantém só chaves presentes na lista de categorias. */
export function pruneCategoryLimits(
  limits: Record<string, number>,
  categories: string[]
): Record<string, number> {
  const allowed = new Set(categories);
  const next: Record<string, number> = {};
  for (const [key, value] of Object.entries(limits)) {
    if (allowed.has(key)) next[key] = value;
  }
  return next;
}

export function computeCategoryLimitProgress(
  spent: number,
  limit: number | null | undefined
): CategoryLimitProgress {
  const safeSpent = Number.isFinite(spent) ? Math.max(0, spent) : 0;
  if (limit == null || !Number.isFinite(limit) || limit <= 0) {
    return {
      hasLimit: false,
      limit: null,
      spent: safeSpent,
      ratio: 0,
      remaining: null,
      over: false,
      overAmount: 0,
    };
  }
  const ratio = safeSpent / limit;
  const remaining = limit - safeSpent;
  const over = safeSpent > limit;
  return {
    hasLimit: true,
    limit,
    spent: safeSpent,
    ratio,
    remaining,
    over,
    overAmount: over ? safeSpent - limit : 0,
  };
}
