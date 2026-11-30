import { supabase } from '@/integrations/supabase/client';
import type { FinanceSettings } from '@/types/domain';
import {
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INCOME_TAGS,
  DEFAULT_INVESTMENT_TAGS,
  DEFAULT_PAYMENT_METHODS,
} from '@/types/finance';
import {
  normalizeExpenseCategoryLimits,
  pruneCategoryLimits,
  renameCategoryLimitKey,
} from '@/utils/business/categoryLimitProgress';
import { throwIfError } from './helpers';

function getDefaultSettings(): FinanceSettings {
  return {
    incomeTags: DEFAULT_INCOME_TAGS,
    expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
    investmentTags: DEFAULT_INVESTMENT_TAGS,
    paymentMethods: DEFAULT_PAYMENT_METHODS,
    expenseCategoryLimits: {},
  };
}

type SettingsColumn = 'income_tags' | 'expense_categories' | 'investment_tags' | 'payment_methods';

function normalizeTagList(tags: string[]): string[] {
  const seen = new Set<string>();
  return tags
    .map((tag) => tag.trim())
    .filter((tag) => {
      if (!tag) return false;
      const key = tag.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

async function updateSettingsColumn(
  userId: string,
  column: SettingsColumn,
  value: string[]
): Promise<void> {
  const normalized = normalizeTagList(value);
  const { data, error } = await supabase
    .from('finance_settings')
    .update({ [column]: normalized })
    .eq('user_id', userId)
    .select('user_id');

  throwIfError(error);

  if (!data || data.length === 0) {
    const defaults = getDefaultSettings();
    const { error: insertError } = await supabase.from('finance_settings').insert({
      user_id: userId,
      income_tags: defaults.incomeTags,
      expense_categories: defaults.expenseCategories,
      investment_tags: defaults.investmentTags,
      payment_methods: defaults.paymentMethods,
      expense_category_limits: defaults.expenseCategoryLimits,
      [column]: normalized,
    });

    throwIfError(insertError);
  }
}

async function upsertExpenseCategoryLimits(
  userId: string,
  limits: Record<string, number>
): Promise<void> {
  const normalized = normalizeExpenseCategoryLimits(limits);
  const { data, error } = await supabase
    .from('finance_settings')
    .update({ expense_category_limits: normalized })
    .eq('user_id', userId)
    .select('user_id');

  throwIfError(error);

  if (!data || data.length === 0) {
    const defaults = getDefaultSettings();
    const { error: insertError } = await supabase.from('finance_settings').insert({
      user_id: userId,
      income_tags: defaults.incomeTags,
      expense_categories: defaults.expenseCategories,
      investment_tags: defaults.investmentTags,
      payment_methods: defaults.paymentMethods,
      expense_category_limits: normalized,
    });
    throwIfError(insertError);
  }
}

export async function getSettings(userId: string): Promise<FinanceSettings> {
  const { data, error } = await supabase
    .from('finance_settings')
    .select(
      'income_tags, expense_categories, investment_tags, payment_methods, expense_category_limits'
    )
    .eq('user_id', userId)
    .maybeSingle();

  throwIfError(error);
  if (!data) return getDefaultSettings();

  return {
    incomeTags: data.income_tags || DEFAULT_INCOME_TAGS,
    expenseCategories: data.expense_categories || DEFAULT_EXPENSE_CATEGORIES,
    investmentTags: data.investment_tags || DEFAULT_INVESTMENT_TAGS,
    paymentMethods: data.payment_methods || DEFAULT_PAYMENT_METHODS,
    expenseCategoryLimits: normalizeExpenseCategoryLimits(data.expense_category_limits),
  };
}

export async function updateInvestmentTagInInvestments(
  userId: string,
  oldTag: string,
  newTag: string
): Promise<void> {
  const { error } = await supabase
    .from('investments')
    .update({ tag: newTag })
    .eq('user_id', userId)
    .eq('tag', oldTag);

  throwIfError(error);
}

/**
 * Rename de tag de aporte: grava a lista direto (rename não é exclusão, então
 * não passa pelo guard de uso) e propaga o novo nome para o histórico.
 */
export async function renameInvestmentTag(
  userId: string,
  oldTag: string,
  newTag: string
): Promise<void> {
  const current = await getSettings(userId);
  const tags = current.investmentTags.map((t) => (t === oldTag ? newTag : t));

  await updateSettingsColumn(userId, 'investment_tags', tags);
  await updateInvestmentTagInInvestments(userId, oldTag, newTag);
}

export async function isIncomeTagInUse(userId: string, tag: string): Promise<boolean> {
  const { count, error } = await supabase
    .from('incomes')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('tag', tag);

  throwIfError(error);
  return (count ?? 0) > 0;
}

export async function isExpenseCategoryInUse(
  userId: string,
  category: string
): Promise<boolean> {
  const { count, error } = await supabase
    .from('expenses')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('category', category);

  throwIfError(error);
  return (count ?? 0) > 0;
}

export async function isInvestmentTagInUse(userId: string, tag: string): Promise<boolean> {
  const { count, error } = await supabase
    .from('investments')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('tag', tag);

  throwIfError(error);
  return (count ?? 0) > 0;
}

export async function updateIncomeTags(userId: string, tags: string[]): Promise<void> {
  const current = await getSettings(userId);
  const removed = current.incomeTags.filter((t) => !tags.includes(t));
  for (const tag of removed) {
    if (await isIncomeTagInUse(userId, tag)) {
      throw new Error(
        'Não é possível excluir: esta categoria está em uso no histórico de entradas'
      );
    }
  }
  await updateSettingsColumn(userId, 'income_tags', tags);
}

export async function updateIncomeTagInIncomes(
  userId: string,
  oldTag: string,
  newTag: string
): Promise<void> {
  const { error } = await supabase
    .from('incomes')
    .update({ tag: newTag })
    .eq('user_id', userId)
    .eq('tag', oldTag);

  throwIfError(error);
}

/** Rename de categoria de entrada: sem guard de uso, propagando para o histórico. */
export async function renameIncomeTag(
  userId: string,
  oldTag: string,
  newTag: string
): Promise<void> {
  const current = await getSettings(userId);
  const tags = current.incomeTags.map((t) => (t === oldTag ? newTag : t));

  await updateSettingsColumn(userId, 'income_tags', tags);
  await updateIncomeTagInIncomes(userId, oldTag, newTag);
}

export async function updateExpenseCategories(
  userId: string,
  categories: string[]
): Promise<void> {
  const current = await getSettings(userId);
  const normalized = normalizeTagList(categories);
  const removed = current.expenseCategories.filter((c) => !normalized.includes(c));
  for (const category of removed) {
    if (await isExpenseCategoryInUse(userId, category)) {
      throw new Error(
        'Não é possível excluir: esta categoria está em uso no histórico de gastos'
      );
    }
  }

  const prunedLimits = pruneCategoryLimits(current.expenseCategoryLimits, normalized);
  const { data, error } = await supabase
    .from('finance_settings')
    .update({
      expense_categories: normalized,
      expense_category_limits: prunedLimits,
    })
    .eq('user_id', userId)
    .select('user_id');

  throwIfError(error);

  if (!data || data.length === 0) {
    const defaults = getDefaultSettings();
    const { error: insertError } = await supabase.from('finance_settings').insert({
      user_id: userId,
      income_tags: defaults.incomeTags,
      expense_categories: normalized,
      investment_tags: defaults.investmentTags,
      payment_methods: defaults.paymentMethods,
      expense_category_limits: prunedLimits,
    });
    throwIfError(insertError);
  }
}

export async function updateInvestmentTags(userId: string, tags: string[]): Promise<void> {
  const current = await getSettings(userId);
  const removed = current.investmentTags.filter((t) => !tags.includes(t));
  for (const tag of removed) {
    if (await isInvestmentTagInUse(userId, tag)) {
      throw new Error(
        'Não é possível excluir: esta tag está em uso no histórico de aportes'
      );
    }
  }
  await updateSettingsColumn(userId, 'investment_tags', tags);
}

export async function updateExpenseCategoryInExpenses(
  userId: string,
  oldCategory: string,
  newCategory: string
): Promise<void> {
  const { error } = await supabase
    .from('expenses')
    .update({ category: newCategory })
    .eq('user_id', userId)
    .eq('category', oldCategory);

  throwIfError(error);
}

/** Rename de categoria de gasto: sem guard de uso, propagando para o histórico + limites. */
export async function renameExpenseCategory(
  userId: string,
  oldCategory: string,
  newCategory: string
): Promise<void> {
  const current = await getSettings(userId);
  const categories = current.expenseCategories.map((c) =>
    c === oldCategory ? newCategory : c
  );
  const limits = renameCategoryLimitKey(
    current.expenseCategoryLimits,
    oldCategory,
    newCategory
  );

  const { data, error } = await supabase
    .from('finance_settings')
    .update({
      expense_categories: normalizeTagList(categories),
      expense_category_limits: limits,
    })
    .eq('user_id', userId)
    .select('user_id');

  throwIfError(error);

  if (!data || data.length === 0) {
    const defaults = getDefaultSettings();
    const { error: insertError } = await supabase.from('finance_settings').insert({
      user_id: userId,
      income_tags: defaults.incomeTags,
      expense_categories: normalizeTagList(categories),
      investment_tags: defaults.investmentTags,
      payment_methods: defaults.paymentMethods,
      expense_category_limits: limits,
    });
    throwIfError(insertError);
  }

  await updateExpenseCategoryInExpenses(userId, oldCategory, newCategory);
}

/** Define ou atualiza o limite mensal de uma categoria (valor > 0). */
export async function setExpenseCategoryLimit(
  userId: string,
  category: string,
  limit: number
): Promise<void> {
  const name = category.trim();
  if (!name) {
    throw new Error('Categoria inválida');
  }
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error('O limite deve ser maior que zero');
  }

  const current = await getSettings(userId);
  const next = {
    ...current.expenseCategoryLimits,
    [name]: limit,
  };
  await upsertExpenseCategoryLimits(userId, next);
}

/** Remove o limite de uma categoria. */
export async function removeExpenseCategoryLimit(
  userId: string,
  category: string
): Promise<void> {
  const current = await getSettings(userId);
  if (!(category in current.expenseCategoryLimits)) return;
  const next = { ...current.expenseCategoryLimits };
  delete next[category];
  await upsertExpenseCategoryLimits(userId, next);
}
