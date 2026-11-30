/**
 * Hook para gerenciar dados financeiros com React Query.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from 'sonner';
import {
  IncomeEntry,
  Expense,
  CreditCard,
  Investment,
  MonthData,
  FinanceSettings,
  getEmptyMonthData,
  DEFAULT_INCOME_TAGS,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INVESTMENT_TAGS,
  DEFAULT_PAYMENT_METHODS,
} from '@/types/finance';
import { financeKeys, financialRuleKeys } from '@/lib/financeQueryKeys';
import {
  fetchMonthBundle,
  fetchYearData,
  type MonthBundle,
} from '@/services/financeQueries';
import {
  getMonthIndex,
  patchYearDataMonth,
  toMonthSnapshot,
} from '@/utils/business/yearDataSync';
import { calculateRemainingMonths, getYearRefreshMonths } from '@/utils/business/repeatMonths';
import { calculateRemainingInstallments } from '@/utils/business/installments';
import { isExpenseOfCard } from '@/utils/business/creditCards';
import { startSaveTiming } from '@/utils/perf/saveTiming';
import * as incomesService from '@/services/incomes';
import * as expensesService from '@/services/expenses';
import * as investmentsService from '@/services/investments';
import * as creditCardsService from '@/services/creditCards';
import * as financialRuleService from '@/services/financialRule';
import * as settingsService from '@/services/settings';

type UseSupabaseFinanceOptions = {
  statisticsEnabled?: boolean;
};

export const useSupabaseFinance = (options: UseSupabaseFinanceOptions = {}) => {
  const { statisticsEnabled = false } = options;
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [initialLoadDone, setInitialLoadDone] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });

  const [creditCards, setCreditCards] = useState<CreditCard[]>([]);
  const [settings, setSettings] = useState<FinanceSettings>({
    incomeTags: DEFAULT_INCOME_TAGS,
    expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
    investmentTags: DEFAULT_INVESTMENT_TAGS,
    paymentMethods: DEFAULT_PAYMENT_METHODS,
    expenseCategoryLimits: {},
  });

  const currentYear = parseInt(currentMonth.split('-')[0], 10);
  const userId = user?.id ?? '';

  const fetchSettings = useCallback(async () => {
    if (!user) return;
    try {
      const data = await settingsService.getSettings(user.id);
      setSettings(data);
    } catch {
      toast.error('Erro ao carregar configurações');
    }
  }, [user]);

  const fetchCreditCards = useCallback(async () => {
    if (!user) return;
    try {
      const data = await creditCardsService.getCreditCards(user.id);
      setCreditCards(data);
    } catch {
      toast.error('Erro ao carregar cartões');
    }
  }, [user]);

  useEffect(() => {
    if (!user || initialLoadDone) return;

    const loadInitialData = async () => {
      await Promise.all([
        fetchSettings(),
        fetchCreditCards(),
      ]);
      setInitialLoadDone(true);
    };

    loadInitialData();
  }, [user, initialLoadDone, fetchSettings, fetchCreditCards]);

  const monthQuery = useQuery({
    queryKey: financeKeys.month(userId, currentMonth),
    queryFn: () => fetchMonthBundle(userId, currentMonth, creditCards),
    enabled: !!user && initialLoadDone,
    staleTime: 30_000,
  });

  const yearQuery = useQuery({
    queryKey: [...financeKeys.year(userId, currentYear), creditCards.length] as const,
    queryFn: () => fetchYearData(userId, currentYear, creditCards),
    enabled: !!user && initialLoadDone && statisticsEnabled,
    staleTime: 5 * 60_000,
  });

  const incomes = monthQuery.data?.incomes ?? [];
  const expenses = monthQuery.data?.expenses ?? [];
  const investments = monthQuery.data?.investments ?? [];
  const cardMonthlyStatus = monthQuery.data?.cardMonthlyStatuses ?? {};
  const yearData = yearQuery.data ?? [];

  const monthKey = financeKeys.month(userId, currentMonth);
  const yearKey = financeKeys.year(userId, currentYear);

  const setMonthBundle = useCallback(
    (updater: (prev: MonthBundle) => MonthBundle) => {
      if (!user) return;
      queryClient.setQueryData<MonthBundle>(monthKey, (prev) => {
        const base: MonthBundle = prev ?? {
          incomes: [],
          expenses: [],
          investments: [],
          cardMonthlyStatuses: {},
        };
        return updater(base);
      });
    },
    [user, queryClient, monthKey]
  );

  const patchYearFromCurrentMonth = useCallback(() => {
    if (!user || !statisticsEnabled) return;
    const existing = queryClient.getQueryData<MonthData[]>(yearKey);
    if (!existing || existing.length !== 12) return;

    const snapshot = toMonthSnapshot(
      { incomes, expenses, investments },
      cardMonthlyStatus
    );
    const monthIndex = getMonthIndex(currentMonth);
    queryClient.setQueryData(
      yearKey,
      patchYearDataMonth(existing, monthIndex, snapshot)
    );
  }, [
    user,
    statisticsEnabled,
    queryClient,
    yearKey,
    incomes,
    expenses,
    investments,
    cardMonthlyStatus,
    currentMonth,
  ]);

  useEffect(() => {
    patchYearFromCurrentMonth();
  }, [patchYearFromCurrentMonth]);

  const refreshYearMonths = useCallback(
    async (yearMonths: string[]) => {
      if (!user) return;

      const monthsInYear = yearMonths.filter(
        (yearMonth) => parseInt(yearMonth.split('-')[0], 10) === currentYear
      );
      if (monthsInYear.length === 0) return;

      await Promise.all(
        monthsInYear.map(async (yearMonth) => {
          try {
            const bundle = await fetchMonthBundle(user.id, yearMonth, creditCards);
            const monthIndex = getMonthIndex(yearMonth);
            queryClient.setQueryData<MonthData[]>(yearKey, (old) => {
              if (!old || old.length !== 12) return old;
              return patchYearDataMonth(
                old,
                monthIndex,
                toMonthSnapshot(bundle, bundle.cardMonthlyStatuses)
              );
            });
          } catch {
            // ignora falha pontual
          }
        })
      );
    },
    [user, creditCards, currentYear, queryClient, yearKey]
  );

  const fetchMonthForYear = useCallback(
    async (yearMonth: string): Promise<MonthData> => {
      if (!user) return getEmptyMonthData();

      const bundle = await fetchMonthBundle(user.id, yearMonth, creditCards);
      const snapshot = toMonthSnapshot(bundle, bundle.cardMonthlyStatuses);

      if (
        statisticsEnabled &&
        parseInt(yearMonth.split('-')[0], 10) === currentYear
      ) {
        const monthIndex = getMonthIndex(yearMonth);
        queryClient.setQueryData<MonthData[]>(yearKey, (old) => {
          if (!old || old.length !== 12) return old;
          return patchYearDataMonth(old, monthIndex, snapshot);
        });
      }

      return snapshot;
    },
    [user, creditCards, statisticsEnabled, currentYear, queryClient, yearKey]
  );

  const invalidateCurrentMonth = useCallback(async () => {
    if (!user) return;
    await queryClient.invalidateQueries({ queryKey: monthKey });
  }, [user, queryClient, monthKey]);

  const refreshAffectedYearMonths = useCallback(
    async (applyToAllMonths: boolean, extraMonths: string[] = []) => {
      const months = getYearRefreshMonths(currentMonth, applyToAllMonths, extraMonths);
      const otherMonths = months.filter((month) => month !== currentMonth);
      if (otherMonths.length === 0) return;
      await refreshYearMonths(otherMonths);
    },
    [currentMonth, refreshYearMonths]
  );

  const scheduleRefreshYearMonths = useCallback(
    (yearMonths: string[]) => {
      const otherMonths = yearMonths.filter((month) => month !== currentMonth);
      if (otherMonths.length === 0) return;
      void refreshYearMonths(otherMonths).catch(() => {
        toast.error('Erro ao atualizar dados do ano');
      });
    },
    [currentMonth, refreshYearMonths]
  );

  const scheduleRefreshAffectedYearMonths = useCallback(
    (applyToAllMonths: boolean, extraMonths: string[] = []) => {
      void refreshAffectedYearMonths(applyToAllMonths, extraMonths).catch(() => {
        toast.error('Erro ao atualizar meses afetados');
      });
    },
    [refreshAffectedYearMonths]
  );

  const getYearData = useCallback(
    async (year: number): Promise<MonthData[]> => {
      if (!user) return Array(12).fill(getEmptyMonthData());

      const data = await fetchYearData(user.id, year, creditCards);
      if (year === currentYear) {
        queryClient.setQueryData(yearKey, data);
      }
      return data;
    },
    [user, creditCards, currentYear, queryClient, yearKey]
  );

  const addIncome = useCallback(
    async (income: Omit<IncomeEntry, 'id'>): Promise<boolean> => {
      if (!user) return false;

      const timing = startSaveTiming('addIncome');
      const tempId = `temp-${Date.now()}`;
      const optimistic: IncomeEntry = { id: tempId, ...income };

      setMonthBundle((prev) => ({
        ...prev,
        incomes: [...prev.incomes, optimistic],
      }));

      try {
        const created = await incomesService.createIncome({
          ...income,
          userId: user.id,
          yearMonth: currentMonth,
          displayOrder: incomes.length,
        });

        setMonthBundle((prev) => ({
          ...prev,
          incomes: prev.incomes
            .filter((i) => i.id !== tempId)
            .concat(created),
        }));

        timing.mark('apiDone');

        if (income.repeatAllMonths) {
          const months = calculateRemainingMonths(currentMonth);
          scheduleRefreshYearMonths([currentMonth, ...months]);
        }

        timing.mark('syncDone');
        timing.end();
        return true;
      } catch {
        toast.error('Erro ao adicionar entrada');
        setMonthBundle((prev) => ({
          ...prev,
          incomes: prev.incomes.filter((i) => i.id !== tempId),
        }));
        timing.end();
        return false;
      }
    },
    [user, currentMonth, incomes.length, setMonthBundle, scheduleRefreshYearMonths]
  );

  const updateIncome = useCallback(
    async (
      id: string,
      updates: Partial<IncomeEntry>,
      applyToAllMonths = false
    ): Promise<boolean> => {
      if (!user) return false;

      const previous = monthQuery.data?.incomes ?? [];
      setMonthBundle((prev) => ({
        ...prev,
        incomes: prev.incomes.map((i) =>
          i.id === id ? { ...i, ...updates } : i
        ),
      }));

      try {
        await incomesService.updateIncome({
          id,
          userId: user.id,
          updates,
          applyToAllMonths,
        });
        if (applyToAllMonths) {
          scheduleRefreshAffectedYearMonths(true);
        }
        return true;
      } catch {
        toast.error('Erro ao atualizar entrada');
        setMonthBundle((prev) => ({ ...prev, incomes: previous }));
        return false;
      }
    },
    [user, monthQuery.data?.incomes, setMonthBundle, scheduleRefreshAffectedYearMonths]
  );

  const deleteIncome = useCallback(
    async (id: string, applyToAllMonths = false): Promise<boolean> => {
      if (!user) return false;

      const previousIncomes = monthQuery.data?.incomes ?? [];

      setMonthBundle((prev) => ({
        ...prev,
        incomes: prev.incomes.filter((i) => i.id !== id),
      }));

      try {
        await incomesService.deleteIncome(id, user.id, applyToAllMonths);
        if (applyToAllMonths) {
          scheduleRefreshAffectedYearMonths(true);
        }
        return true;
      } catch {
        toast.error('Erro ao excluir entrada');
        setMonthBundle((prev) => ({
          ...prev,
          incomes: previousIncomes,
        }));
        return false;
      }
    },
    [user, monthQuery.data?.incomes, setMonthBundle, scheduleRefreshAffectedYearMonths]
  );

  const reorderIncomes = useCallback(
    async (newIncomes: IncomeEntry[]) => {
      if (!user) return;
      setMonthBundle((prev) => ({ ...prev, incomes: newIncomes }));
      try {
        await incomesService.reorderIncomes(newIncomes, user.id, currentMonth);
      } catch {
        toast.error('Erro ao reordenar entradas');
      }
    },
    [user, currentMonth, setMonthBundle]
  );

  const addExpense = useCallback(
    async (
      expense: Omit<Expense, 'id'>,
      yearMonthOverride?: string
    ): Promise<Expense | null> => {
      if (!user) return null;

      const targetMonth = yearMonthOverride || currentMonth;
      const timing = startSaveTiming('addExpense');
      const sanitized: Omit<Expense, 'id'> = expense;

      const tempId = `temp-${Date.now()}`;
      const optimistic: Expense = { id: tempId, ...sanitized };
      const affectsOpenMonth = targetMonth === currentMonth;

      if (affectsOpenMonth) {
        setMonthBundle((prev) => ({
          ...prev,
          expenses: [...prev.expenses, optimistic],
        }));
      }

      try {
        const created = await expensesService.createExpense({
          ...sanitized,
          userId: user.id,
          yearMonth: targetMonth,
          displayOrder: affectsOpenMonth ? expenses.length : 0,
        });

        if (affectsOpenMonth) {
          setMonthBundle((prev) => ({
            ...prev,
            expenses: prev.expenses
              .filter((e) => e.id !== tempId)
              .concat(created),
          }));
        }

        timing.mark('apiDone');

        const needsMultiMonthRefresh =
          (sanitized.type === 'fixed' && sanitized.repeatAllMonths) ||
          (sanitized.type === 'installment' &&
            sanitized.currentInstallment != null &&
            sanitized.totalInstallments != null) ||
          !affectsOpenMonth;

        if (needsMultiMonthRefresh) {
          const affectedMonths = [targetMonth];
          if (sanitized.type === 'fixed' && sanitized.repeatAllMonths) {
            affectedMonths.push(...calculateRemainingMonths(targetMonth));
          }
          if (
            sanitized.type === 'installment' &&
            sanitized.currentInstallment != null &&
            sanitized.totalInstallments != null
          ) {
            const installments = calculateRemainingInstallments(
              targetMonth,
              sanitized.currentInstallment,
              sanitized.totalInstallments
            );
            affectedMonths.push(...installments.map((i) => i.yearMonth));
          }
          scheduleRefreshAffectedYearMonths(false, affectedMonths);
        }

        timing.mark('syncDone');
        timing.end();
        return created;
      } catch {
        toast.error('Erro ao adicionar gasto');
        if (affectsOpenMonth) {
          setMonthBundle((prev) => ({
            ...prev,
            expenses: prev.expenses.filter((e) => e.id !== tempId),
          }));
        }
        timing.end();
        return null;
      }
    },
    [
      user,
      currentMonth,
      expenses.length,
      setMonthBundle,
      scheduleRefreshAffectedYearMonths,
    ]
  );

  const updateExpense = useCallback(
    async (
      id: string,
      updates: Partial<Expense>,
      applyToAllMonths = false
    ): Promise<boolean> => {
      if (!user) return false;

      const timing = startSaveTiming('updateExpense');
      const previous = monthQuery.data?.expenses ?? [];
      const current = previous.find((e) => e.id === id);
      const sanitized: Partial<Expense> = updates;

      const typeChanged =
        sanitized.type !== undefined && current != null && sanitized.type !== current.type;

      // Type change always applies to this record only (Q1-A)
      const effectiveApplyToAll = typeChanged ? false : applyToAllMonths;

      setMonthBundle((prev) => ({
        ...prev,
        expenses: prev.expenses.map((e) =>
          e.id === id
            ? {
                ...e,
                ...sanitized,
                ...(typeChanged ? { baseExpenseId: undefined } : {}),
              }
            : e
        ),
      }));

      try {
        await expensesService.updateExpense({
          id,
          userId: user.id,
          updates: sanitized,
          applyToAllMonths: effectiveApplyToAll,
        });
        timing.mark('apiDone');

        const generatesSeries =
          typeChanged &&
          ((sanitized.type === 'fixed' && sanitized.repeatAllMonths) ||
            (sanitized.type === 'installment' &&
              sanitized.currentInstallment != null &&
              sanitized.totalInstallments != null));

        if (effectiveApplyToAll || generatesSeries) {
          if (generatesSeries) {
            const affectedMonths = [currentMonth];
            if (sanitized.type === 'fixed' && sanitized.repeatAllMonths) {
              affectedMonths.push(...calculateRemainingMonths(currentMonth));
            }
            if (
              sanitized.type === 'installment' &&
              sanitized.currentInstallment != null &&
              sanitized.totalInstallments != null
            ) {
              const installments = calculateRemainingInstallments(
                currentMonth,
                sanitized.currentInstallment,
                sanitized.totalInstallments
              );
              affectedMonths.push(...installments.map((i) => i.yearMonth));
            }
            scheduleRefreshAffectedYearMonths(false, affectedMonths);
          } else {
            scheduleRefreshAffectedYearMonths(true);
          }
        }

        timing.mark('syncDone');
        timing.end();
        return true;
      } catch {
        toast.error('Erro ao atualizar gasto');
        setMonthBundle((prev) => ({ ...prev, expenses: previous }));
        timing.end();
        return false;
      }
    },
    [
      user,
      monthQuery.data?.expenses,
      currentMonth,
      setMonthBundle,
      scheduleRefreshAffectedYearMonths,
    ]
  );

  const deleteExpense = useCallback(
    async (id: string, applyToAllMonths = false): Promise<boolean> => {
      if (!user) return false;

      const previous = monthQuery.data?.expenses ?? [];
      setMonthBundle((prev) => ({
        ...prev,
        expenses: prev.expenses.filter((e) => e.id !== id),
      }));

      try {
        await expensesService.deleteExpense(id, user.id, applyToAllMonths);
        if (applyToAllMonths) {
          scheduleRefreshAffectedYearMonths(true);
        }
        return true;
      } catch {
        toast.error('Erro ao excluir gasto');
        setMonthBundle((prev) => ({ ...prev, expenses: previous }));
        return false;
      }
    },
    [user, monthQuery.data?.expenses, setMonthBundle, scheduleRefreshAffectedYearMonths]
  );

  const deleteInstallmentExpense = useCallback(
    async (expense: Expense): Promise<boolean> => {
      if (!user) return false;

      const previous = monthQuery.data?.expenses ?? [];
      setMonthBundle((prev) => ({
        ...prev,
        expenses: prev.expenses.filter((e) => e.id !== expense.id),
      }));

      try {
        await expensesService.deleteInstallmentExpense(expense, user.id);
        void invalidateCurrentMonth().catch(() => {
          toast.error('Erro ao atualizar dados do mês');
        });
        return true;
      } catch {
        toast.error('Erro ao excluir parcelas');
        setMonthBundle((prev) => ({ ...prev, expenses: previous }));
        return false;
      }
    },
    [user, monthQuery.data?.expenses, setMonthBundle, invalidateCurrentMonth]
  );

  const reorderExpenses = useCallback(
    async (newExpenses: Expense[]) => {
      if (!user) return;
      setMonthBundle((prev) => ({ ...prev, expenses: newExpenses }));
      try {
        await expensesService.reorderExpenses(newExpenses, user.id);
      } catch {
        toast.error('Erro ao reordenar gastos');
      }
    },
    [user, setMonthBundle]
  );

  const addCreditCard = useCallback(
    async (card: Omit<CreditCard, 'id'>): Promise<boolean> => {
      if (!user) return false;

      const tempId = `temp-${Date.now()}`;
      const optimistic: CreditCard = { id: tempId, ...card };
      setCreditCards((prev) => [...prev, optimistic]);

      try {
        const created = await creditCardsService.createCreditCard({
          ...card,
          userId: user.id,
          displayOrder: creditCards.length,
        });
        setCreditCards((prev) =>
          prev.filter((c) => c.id !== tempId).concat(created)
        );
        return true;
      } catch {
        toast.error('Erro ao adicionar cartão');
        setCreditCards((prev) => prev.filter((c) => c.id !== tempId));
        return false;
      }
    },
    [user, creditCards.length]
  );

  const updateCreditCard = useCallback(
    async (id: string, updates: Partial<CreditCard>): Promise<boolean> => {
      if (!user) return false;

      const previousCards = [...creditCards];
      setCreditCards((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...updates } : c))
      );

      try {
        await creditCardsService.updateCreditCard({
          id,
          userId: user.id,
          updates,
        });
        if (updates.name !== undefined) {
          void invalidateCurrentMonth().catch(() => {
            toast.error('Erro ao atualizar dados do mês');
          });
        }
        return true;
      } catch (error: unknown) {
        const errorMessage =
          error instanceof Error ? error.message : 'Erro ao atualizar cartão';
        toast.error(errorMessage);
        setCreditCards(previousCards);
        return false;
      }
    },
    [user, creditCards, invalidateCurrentMonth]
  );

  const deleteCreditCard = useCallback(
    async (id: string): Promise<boolean> => {
      if (!user) return false;

      const previousCards = [...creditCards];
      setCreditCards((prev) => prev.filter((c) => c.id !== id));

      try {
        await creditCardsService.deleteCreditCard(id, user.id);
        return true;
      } catch {
        toast.error('Erro ao excluir cartão');
        setCreditCards(previousCards);
        return false;
      }
    },
    [user, creditCards]
  );

  const getCreditCardTotal = useCallback(
    (card: Pick<CreditCard, 'id' | 'name'>): number => {
      return expenses
        .filter((e) => isExpenseOfCard(e, card))
        .reduce((sum, e) => sum + e.value, 0);
    },
    [expenses]
  );

  const canDeleteCard = useCallback(
    async (card: Pick<CreditCard, 'id' | 'name'>): Promise<boolean> => {
      if (!user) return true;
      try {
        return await creditCardsService.canDeleteCreditCard(card.id, card.name, user.id);
      } catch {
        return false;
      }
    },
    [user]
  );

  const cardNameExists = useCallback(
    (name: string, excludeId?: string): boolean => {
      return creditCards.some(
        (c) => c.name.toLowerCase() === name.toLowerCase() && c.id !== excludeId
      );
    },
    [creditCards]
  );

  const getCardPaidStatus = useCallback(
    (cardId: string): boolean => cardMonthlyStatus[cardId] || false,
    [cardMonthlyStatus]
  );

  const addInvestment = useCallback(
    async (investment: Omit<Investment, 'id'>): Promise<boolean> => {
      if (!user) return false;

      const timing = startSaveTiming('addInvestment');
      const tempId = `temp-${Date.now()}`;
      const optimistic: Investment = { id: tempId, ...investment };

      setMonthBundle((prev) => ({
        ...prev,
        investments: [...prev.investments, optimistic],
      }));

      try {
        const created = await investmentsService.createInvestment({
          ...investment,
          userId: user.id,
          yearMonth: currentMonth,
          displayOrder: investments.length,
        });

        setMonthBundle((prev) => ({
          ...prev,
          investments: prev.investments
            .filter((i) => i.id !== tempId)
            .concat(created),
        }));

        timing.mark('apiDone');

        if (investment.repeatAllMonths) {
          const months = calculateRemainingMonths(currentMonth);
          scheduleRefreshYearMonths([currentMonth, ...months]);
        }

        timing.mark('syncDone');
        timing.end();
        return true;
      } catch {
        toast.error('Erro ao adicionar investimento');
        setMonthBundle((prev) => ({
          ...prev,
          investments: prev.investments.filter((i) => i.id !== tempId),
        }));
        timing.end();
        return false;
      }
    },
    [user, currentMonth, investments.length, setMonthBundle, scheduleRefreshYearMonths]
  );

  const updateInvestment = useCallback(
    async (
      id: string,
      updates: Partial<Investment>,
      applyToAllMonths = false
    ): Promise<boolean> => {
      if (!user) return false;

      const previous = monthQuery.data?.investments ?? [];
      setMonthBundle((prev) => ({
        ...prev,
        investments: prev.investments.map((i) =>
          i.id === id ? { ...i, ...updates } : i
        ),
      }));

      try {
        await investmentsService.updateInvestment({
          id,
          userId: user.id,
          updates,
          applyToAllMonths,
        });
        if (applyToAllMonths) {
          scheduleRefreshAffectedYearMonths(true);
        }
        return true;
      } catch {
        toast.error('Erro ao atualizar investimento');
        setMonthBundle((prev) => ({ ...prev, investments: previous }));
        return false;
      }
    },
    [user, monthQuery.data?.investments, setMonthBundle, scheduleRefreshAffectedYearMonths]
  );

  const deleteInvestment = useCallback(
    async (id: string, applyToAllMonths = false): Promise<boolean> => {
      if (!user) return false;

      const previous = monthQuery.data?.investments ?? [];
      setMonthBundle((prev) => ({
        ...prev,
        investments: prev.investments.filter((i) => i.id !== id),
      }));

      try {
        await investmentsService.deleteInvestment(id, user.id, applyToAllMonths);
        if (applyToAllMonths) {
          scheduleRefreshAffectedYearMonths(true);
        }
        return true;
      } catch {
        toast.error('Erro ao excluir investimento');
        setMonthBundle((prev) => ({ ...prev, investments: previous }));
        return false;
      }
    },
    [user, monthQuery.data?.investments, setMonthBundle, scheduleRefreshAffectedYearMonths]
  );

  const reorderInvestments = useCallback(
    async (newInvestments: Investment[]) => {
      if (!user) return;
      setMonthBundle((prev) => ({ ...prev, investments: newInvestments }));
      try {
        await investmentsService.reorderInvestments(newInvestments, user.id);
      } catch {
        toast.error('Erro ao reordenar investimentos');
      }
    },
    [user, setMonthBundle]
  );

  const addInvestmentTag = useCallback(
    async (tag: string) => {
      if (!user) return;
      const newTags = [...settings.investmentTags, tag];
      try {
        await settingsService.updateInvestmentTags(user.id, newTags);
        setSettings((prev) => ({ ...prev, investmentTags: newTags }));
      } catch {
        toast.error('Erro ao adicionar tag');
      }
    },
    [user, settings.investmentTags]
  );

  const updateInvestmentTag = useCallback(
    async (oldTag: string, newTag: string) => {
      if (!user) return;
      const newTags = settings.investmentTags.map((t) =>
        t === oldTag ? newTag : t
      );
      try {
        await settingsService.renameInvestmentTag(user.id, oldTag, newTag);
        setSettings((prev) => ({ ...prev, investmentTags: newTags }));
        setMonthBundle((prev) => ({
          ...prev,
          investments: prev.investments.map((inv) =>
            inv.tag === oldTag ? { ...inv, tag: newTag } : inv
          ),
        }));
      } catch {
        toast.error('Erro ao atualizar tag');
      }
    },
    [user, settings.investmentTags, setMonthBundle]
  );

  const deleteInvestmentTag = useCallback(
    async (tag: string) => {
      if (!user) return;
      const newTags = settings.investmentTags.filter((t) => t !== tag);
      try {
        await settingsService.updateInvestmentTags(user.id, newTags);
        setSettings((prev) => ({ ...prev, investmentTags: newTags }));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Erro ao excluir tag';
        toast.error(message);
        throw error;
      }
    },
    [user, settings.investmentTags]
  );

  const addIncomeTag = useCallback(
    async (tag: string) => {
      if (!user) return;
      const newTags = [...settings.incomeTags, tag];
      try {
        await settingsService.updateIncomeTags(user.id, newTags);
        setSettings((prev) => ({ ...prev, incomeTags: newTags }));
      } catch {
        toast.error('Erro ao adicionar categoria');
      }
    },
    [user, settings.incomeTags]
  );

  const updateIncomeTag = useCallback(
    async (oldTag: string, newTag: string) => {
      if (!user) return;
      const newTags = settings.incomeTags.map((t) =>
        t === oldTag ? newTag : t
      );
      try {
        await settingsService.renameIncomeTag(user.id, oldTag, newTag);
        setSettings((prev) => ({ ...prev, incomeTags: newTags }));
        setMonthBundle((prev) => ({
          ...prev,
          incomes: prev.incomes.map((income) =>
            income.tag === oldTag ? { ...income, tag: newTag } : income
          ),
        }));
      } catch {
        toast.error('Erro ao atualizar categoria');
      }
    },
    [user, settings.incomeTags, setMonthBundle]
  );

  const deleteIncomeTag = useCallback(
    async (tag: string) => {
      if (!user) return;
      const newTags = settings.incomeTags.filter((t) => t !== tag);
      try {
        await settingsService.updateIncomeTags(user.id, newTags);
        setSettings((prev) => ({ ...prev, incomeTags: newTags }));
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'Erro ao excluir categoria';
        toast.error(message);
        throw error;
      }
    },
    [user, settings.incomeTags]
  );

  const addExpenseCategory = useCallback(
    async (category: string) => {
      if (!user) return;
      const newCategories = [...settings.expenseCategories, category];
      try {
        await settingsService.updateExpenseCategories(user.id, newCategories);
        setSettings((prev) => ({ ...prev, expenseCategories: newCategories }));
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'Erro ao adicionar categoria de gasto';
        toast.error(message);
        throw error;
      }
    },
    [user, settings.expenseCategories]
  );

  const updateExpenseCategory = useCallback(
    async (oldCategory: string, newCategory: string) => {
      if (!user) return;
      const newCategories = settings.expenseCategories.map((c) =>
        c === oldCategory ? newCategory : c
      );
      try {
        // Mapping antes do rename nos gastos (CA-04: evita chave órfã).
        await financialRuleService.renameCategoryInMapping(oldCategory, newCategory);
        await queryClient.invalidateQueries({
          queryKey: financialRuleKeys.detail(user.id),
        });
        await settingsService.renameExpenseCategory(user.id, oldCategory, newCategory);
        setSettings((prev) => {
          const limits = { ...prev.expenseCategoryLimits };
          if (oldCategory in limits) {
            limits[newCategory] = limits[oldCategory];
            delete limits[oldCategory];
          }
          return {
            ...prev,
            expenseCategories: newCategories,
            expenseCategoryLimits: limits,
          };
        });
        setMonthBundle((prev) => ({
          ...prev,
          expenses: prev.expenses.map((expense) =>
            expense.category === oldCategory
              ? { ...expense, category: newCategory }
              : expense
          ),
        }));
      } catch {
        toast.error('Erro ao atualizar categoria de gasto');
      }
    },
    [user, settings.expenseCategories, setMonthBundle, queryClient]
  );

  const deleteExpenseCategory = useCallback(
    async (category: string) => {
      if (!user) return;
      const newCategories = settings.expenseCategories.filter(
        (c) => c !== category
      );
      try {
        await settingsService.updateExpenseCategories(user.id, newCategories);
        setSettings((prev) => {
          const limits = { ...prev.expenseCategoryLimits };
          delete limits[category];
          return {
            ...prev,
            expenseCategories: newCategories,
            expenseCategoryLimits: limits,
          };
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'Erro ao excluir categoria de gasto';
        toast.error(message);
        throw error;
      }
    },
    [user, settings.expenseCategories]
  );

  const setExpenseCategoryLimit = useCallback(
    async (category: string, limit: number) => {
      if (!user) return;
      try {
        await settingsService.setExpenseCategoryLimit(user.id, category, limit);
        setSettings((prev) => ({
          ...prev,
          expenseCategoryLimits: {
            ...prev.expenseCategoryLimits,
            [category]: limit,
          },
        }));
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Erro ao salvar limite de categoria';
        toast.error(message);
        throw error;
      }
    },
    [user]
  );

  const removeExpenseCategoryLimit = useCallback(
    async (category: string) => {
      if (!user) return;
      try {
        await settingsService.removeExpenseCategoryLimit(user.id, category);
        setSettings((prev) => {
          const limits = { ...prev.expenseCategoryLimits };
          delete limits[category];
          return { ...prev, expenseCategoryLimits: limits };
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Erro ao remover limite de categoria';
        toast.error(message);
        throw error;
      }
    },
    [user]
  );

  const payCardInvoice = useCallback(
    async (cardId: string): Promise<boolean> => {
      if (!user) return false;

      const timing = startSaveTiming('payCardInvoice');
      const card = creditCards.find((c) => c.id === cardId);
      if (!card) return false;

      const previousStatuses = { ...cardMonthlyStatus };

      setMonthBundle((prev) => ({
        ...prev,
        cardMonthlyStatuses: { ...prev.cardMonthlyStatuses, [cardId]: true },
      }));

      try {
        await creditCardsService.setCardMonthlyStatus(
          user.id,
          cardId,
          currentMonth,
          true
        );

        timing.mark('apiDone');
        timing.mark('syncDone');
        timing.end();
        return true;
      } catch {
        setMonthBundle((prev) => ({
          ...prev,
          cardMonthlyStatuses: previousStatuses,
        }));
        toast.error('Erro ao registrar pagamento da fatura');
        timing.end();
        return false;
      }
    },
    [user, creditCards, cardMonthlyStatus, currentMonth, setMonthBundle]
  );

  const unpayCardInvoice = useCallback(
    async (cardId: string): Promise<boolean> => {
      if (!user) return false;

      const previousStatuses = { ...cardMonthlyStatus };

      setMonthBundle((prev) => ({
        ...prev,
        cardMonthlyStatuses: { ...prev.cardMonthlyStatuses, [cardId]: false },
      }));

      try {
        await creditCardsService.setCardMonthlyStatus(
          user.id,
          cardId,
          currentMonth,
          false
        );
        return true;
      } catch {
        setMonthBundle((prev) => ({
          ...prev,
          cardMonthlyStatuses: previousStatuses,
        }));
        toast.error('Erro ao desmarcar fatura');
        return false;
      }
    },
    [user, cardMonthlyStatus, currentMonth, setMonthBundle]
  );

  const setCardPaidStatus = useCallback(
    async (cardId: string, paid: boolean): Promise<boolean> => {
      if (paid) {
        return payCardInvoice(cardId);
      }
      return unpayCardInvoice(cardId);
    },
    [payCardInvoice, unpayCardInvoice]
  );

  const monthData: MonthData = useMemo(
    () => ({ incomes, expenses, investments }),
    [incomes, expenses, investments]
  );

  const loading = !initialLoadDone || (monthQuery.isLoading && !monthQuery.data);
  const monthRefetching = monthQuery.isFetching && !!monthQuery.data;
  const loadingYearData =
    yearQuery.isLoading || (yearQuery.isFetching && yearData.length > 0);

  return {
    loading,
    monthRefetching,
    currentMonth,
    setCurrentMonth,
    monthData,
    settings,
    creditCards,
    cardMonthlyStatus,
    yearData,
    loadingYearData,
    addIncome,
    updateIncome,
    deleteIncome,
    reorderIncomes,
    addExpense,
    updateExpense,
    deleteExpense,
    deleteInstallmentExpense,
    reorderExpenses,
    addCreditCard,
    updateCreditCard,
    deleteCreditCard,
    getCreditCardTotal,
    canDeleteCard,
    cardNameExists,
    getCardPaidStatus,
    setCardPaidStatus,
    payCardInvoice,
    unpayCardInvoice,
    addInvestment,
    updateInvestment,
    deleteInvestment,
    reorderInvestments,
    addInvestmentTag,
    updateInvestmentTag,
    deleteInvestmentTag,
    addExpenseCategory,
    updateExpenseCategory,
    deleteExpenseCategory,
    setExpenseCategoryLimit,
    removeExpenseCategoryLimit,
    addIncomeTag,
    updateIncomeTag,
    deleteIncomeTag,
    getYearData,
    fetchMonthForYear,
    refreshData: invalidateCurrentMonth,
  };
};
