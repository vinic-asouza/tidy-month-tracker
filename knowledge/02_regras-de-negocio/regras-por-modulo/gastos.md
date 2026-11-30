---
type: regras-modulo
modulo: gastos
ultima_atualizacao: 2026-11-30
---

# Gastos

`ExpenseSection`. Cartão: [`cartoes.md`](./cartoes.md). Conquista de desejo: [`desejos.md`](./desejos.md). Importação CSV: [`../../04_modulos/gastos.md`](../../04_modulos/gastos.md).

---

## DUP-01 — Possível duplicata (mesmo mês)

Antes de **criar** (não na edição do próprio id), se já existir lançamento com os **quatro** campos iguais no mês aberto, o app **alerta** e só grava após confirmação explícita. Não há UNIQUE no banco.

| Campo | Critério |
| --- | --- |
| Descrição | Igualdade após `normalizeDescription` (lower, sem acentos) |
| Categoria / tag | Igualdade após `trim` (gasto: categoria; entrada/investimento: tag) |
| Valor | Igualdade com tolerância de R$ 0,01 |
| Data | Igualdade exata `YYYY-MM-DD` |

- **Gastos:** aplica-se a create de tipo **variável** (manual e CSV `create_variable`).
- **Entradas / investimentos:** mesma regra no create manual (ver módulos respectivos).
- Fixo/parcela no CSV continuam no fluxo Associar/Revisar (CSV-02/03); DUP-01 **não** os substitui.
- Duplicata legítima (ex.: dois cafés iguais no mesmo dia) permanece possível após “Criar mesmo assim”.

---

## RN-X01 — Tipos

| Tipo | Uso |
| --- | --- |
| Fixo | Recorre no ano civil (RN-G05) |
| Variável | Pontual no mês |
| Parcelado | Série com `installmentNumber` / total; **pode cruzar o ano** (`installments.ts`) |

## RN-X02 — Nascimento

`paid = false`. Categoria, forma de pagamento, descrição e valor > 0 obrigatórios.

## RN-X03 — Efetivação não-cartão

Marcar pago é só o **toggle** de `paid` (`StatusToggleBadge`), sem diálogo nem carteira.

## RN-X04 — Gasto no cartão

Sem checkbox pago no item. Status vem da **fatura** daquele mês. Não há débito por lançamento; a fatura paga (`credit_card_monthly_status`, RN-C03) efetiva todos os gastos do cartão no mês.

## RN-X05 — Parcelas

- Excluir “este mês”: só o registro corrente; a série pode ficar com buraco.
- Excluir “todas”: série pelo `base_expense_id`.
- Editar em lote **parcelado**: atualiza a **série inteira** (parcelas passadas, atual e futuras), sem copiar pago.
- Editar em lote **fixo**: só `year_month >=` o mês aberto (resto do ano civil), sem copiar pago.
- A diferença parcelado vs fixo é intencional (produto): parcelado pode cruzar o ano; fixo vive no ano civil.

## RN-X06 — Categorias

CRUD na seção. Em uso: não exclui. Renomear: propaga. Mapeamento na regra financeira é outro passo ([`regra-financeira.md`](./regra-financeira.md)).

## RN-X07 — Troca de tipo na edição (DEV-104)

No formulário de criar/editar, trocar Fixo / Variável / Parcelado **preserva** campos comuns (categoria, descrição, valor, pagamento, data).

Ao **salvar** com `type` diferente do persistido:

- Aplica **somente** ao registro do mês/parcela aberto — **não** propaga via “aplicar a todos”.
- **Desvincula** da série antiga (`base_expense_id = null`). Se o item era raiz, promove o próximo irmão a nova raiz; irmãos permanecem no tipo antigo.
- Sanitiza campos do tipo destino (parcelas / `repeat_all_months`).
- Se o destino for fixo com “repetir todos os meses” ou parcelado com total > parcela atual, **gera** o restante da série como no create (RN-G05 / RN-X05).

## RN-X09 — Limite de categoria (DEV-188)

Limite mensal opcional em R$ por nome de categoria (`finance_settings.expense_category_limits`).

- Ausência de chave = sem teto.
- Valor deve ser `> 0`.
- Comparação no Resumo de Gastos: soma de **todos** os gastos da categoria no mês aberto (mesma base da aba).
- **Não** bloqueia create/update de gasto.
- Rename de categoria move a chave; exclusão da categoria das settings remove a chave.
- Distinto do limite de crédito do cartão e das metas da regra 50/30/20.

## RN-X08 — Data por ocorrência na série (DEV-176)

Cada linha de série (fixo com `repeat_all_months` ou parcelado) persiste `date` = **mesmo dia do root** rebaseado no `year_month` da ocorrência.

- Meses com menos dias: **clamp** ao último dia válido (ex.: 31 → fev 28/29, abr 30).
- Aplica-se na criação (RPC `create_expense_with_series`), em geração tardia de parcelas, ao ligar repeat / type-change que gera série, e na edição em lote que altera `date`.
- Alinhado a `rebaseDateToYearMonth` (CSV) e à função SQL `rebase_date_to_year_month`.

---

## Importação CSV assistida (DEV-103)

Exceção à política de “sem importação automática”. Só **gastos**. Preserva RN-X01–X07, RN-G01/G02/G04/G05, RN-X04 / RN-C02–C03.

| ID | Regra |
| --- | --- |
| **CSV-01** | Upload e mapeamento **não** criam nem atualizam `expenses`. Gravação só após **Importar selecionados**. |
| **CSV-02** | Match com fixo/parcela existente é **sugestão**. Nunca auto-vincular só por score. Ambiguidade → estado **Revisar** (fora do lote até decidir). |
| **CSV-03** | **Associar existente** atualiza a linha escolhida; **não** cria segundo gasto no mês. |
| **CSV-04** | Origem **conta**: métodos `DEFAULT_PAYMENT_METHODS`; efetivar opcional (default off; só marca `paid`). Origem **cartão X**: `paymentMethod` = nome do cartão; sem efetivar (RN-X04). |
| **CSV-05** | Data da linha ≠ mês aberto na UI → exige escolha explícita (data/mês do CSV **ou** mês da UI) antes de importar. |
| **CSV-06** | Detecção de parcela no CSV é **heurística + evidência na revisão**, não gravação automática. Coluna **Parcela** (se mapeada) tem prioridade sobre a descrição; `Única` / `À vista` / `1x` / `1/1` → **sem** série. Se detectar N/total (ou `Nx` → atual=1), sugerir **Novo parcelado**, exibir badge `N/total` e pré-preencher parcela/total. Override da ação pelo usuário prevalece; se houver detecção e a ação não for criar parcelado, avisar. |
| **CSV-07** | Em **Associar existente**, a categoria da linha é pré-preenchida com a do item associado; troca de associação ressincroniza; override manual de categoria é preservado até nova troca (DEV-182). |
| **CSV-08** | Linha que criaria **variável** com match DUP-01 no mês exibe aviso de possível duplicata; import da linha exige confirmação explícita ou Ignorar — sem auto-Ignorar nem auto-Associar (DEV-184). |

### Comportamentos adicionais

- Valor Finto sempre `> 0`; créditos / valor ≤ 0 → inelegíveis (ignorar).
- Ações por linha: novo variável · novo parcelado · tornar fixo (± `repeatAllMonths`, default off) · associar existente · ignorar · revisar.
- Novo parcelado: série a partir da parcela atual em diante (não inventa passado).
- Mapeamento opcional: coluna Parcela; guess de headers inclui `Parcela` e `title` → Descrição (ex.: Nubank).
- Padrões suportados na célula/descrição: `N/M`, `N/Mx`, `PARC N/M`, `N de M`, `Nx` / `Nx R$ …` (atual=1).
- Estado só na sessão do modal; re-upload = nova sessão. Sem inbox / `external_id` / presets de banco.
- Lote com falha parcial: linhas válidas gravam; inválidas falham com relatório.
