import { describe, expect, it } from 'vitest';
import {
  computeCategoryLimitProgress,
  normalizeExpenseCategoryLimits,
  pruneCategoryLimits,
  renameCategoryLimitKey,
} from '../categoryLimitProgress';

describe('normalizeExpenseCategoryLimits', () => {
  it('aceita mapa válido e ignora inválidos', () => {
    expect(
      normalizeExpenseCategoryLimits({
        Mercado: 800,
        Lanches: '200',
        Lazer: 0,
        '': 50,
        Ruim: -10,
        Nulo: null,
      })
    ).toEqual({ Mercado: 800, Lanches: 200 });
  });

  it('retorna {} para raw inválido', () => {
    expect(normalizeExpenseCategoryLimits(null)).toEqual({});
    expect(normalizeExpenseCategoryLimits([])).toEqual({});
    expect(normalizeExpenseCategoryLimits('x')).toEqual({});
  });
});

describe('renameCategoryLimitKey', () => {
  it('move a chave e remove a antiga', () => {
    expect(
      renameCategoryLimitKey({ Lazer: 300, Mercado: 800 }, 'Lazer', 'Entretenimento')
    ).toEqual({ Entretenimento: 300, Mercado: 800 });
  });

  it('não altera se a chave antiga não existe', () => {
    const limits = { Mercado: 800 };
    expect(renameCategoryLimitKey(limits, 'Lazer', 'Entretenimento')).toBe(limits);
  });
});

describe('pruneCategoryLimits', () => {
  it('remove chaves fora da lista de categorias', () => {
    expect(
      pruneCategoryLimits({ Mercado: 800, Lazer: 300, Fantasma: 10 }, ['Mercado', 'Lazer'])
    ).toEqual({ Mercado: 800, Lazer: 300 });
  });
});

describe('computeCategoryLimitProgress', () => {
  it('sem limite', () => {
    expect(computeCategoryLimitProgress(450, null)).toMatchObject({
      hasLimit: false,
      limit: null,
      spent: 450,
      over: false,
      remaining: null,
    });
  });

  it('abaixo do limite', () => {
    expect(computeCategoryLimitProgress(450, 800)).toMatchObject({
      hasLimit: true,
      ratio: 450 / 800,
      remaining: 350,
      over: false,
      overAmount: 0,
    });
  });

  it('igual ao limite', () => {
    expect(computeCategoryLimitProgress(200, 200)).toMatchObject({
      over: false,
      remaining: 0,
      ratio: 1,
    });
  });

  it('acima do limite', () => {
    expect(computeCategoryLimitProgress(250, 200)).toMatchObject({
      over: true,
      remaining: -50,
      overAmount: 50,
      ratio: 1.25,
    });
  });
});
