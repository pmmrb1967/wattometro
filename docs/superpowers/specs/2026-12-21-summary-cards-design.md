# Cartões de resumo no topo das páginas

Data: 2026-12-21. Aprovado pelo Paulo na conversa; começar pelo Consumo.

## Porquê

As páginas (Consumo, Potência, Tarifários, Qualidade) abrem com uma coluna de
cartões largos: a conclusão principal está dentro do primeiro e as outras só
aparecem a deslizar. O Faturómetro (`src/components/summary-cards.css`) e o
Ifanalysis (`components/StatCard.jsx`) abrem cada página com uma fila de cartões
de resumo que dão as conclusões de relance e levam ao detalhe.

## Objetivos

- Uma fila de 3–4 cartões por baixo dos separadores de cada página: rótulo,
  valor grande, detalhe curto; o cartão inteiro é um link para a secção
  (`#id`, já tratado por `use-hash-scroll.ts`) ou para o separador.
- Tom por cartão: neutro, poupança (verde) ou atenção (barra de topo âmbar).
- Ícone pequeno por cartão, no traço dos ícones do menu (`NavIcon.tsx`).
- 1 coluna no telemóvel, 2 em ecrãs médios, até 4 em largura.

## Não objetivos / anti-objetivos

- Nenhum número novo: os cartões mostram só o que o código já calcula (regra 3).
- Sem números repetidos: o valor grande sai da secção e fica no cartão; a
  secção mantém o detalhe (tabela, gráfico, «Como é calculado»).
- Definições fica de fora (formulários). Aparelhos e Equipamentos: ver no fim.
- Os cálculos não correm duas vezes: a página calcula uma vez e passa o
  resultado aos cartões e às secções.

## Abordagens consideradas

1. **Componente único `SummaryCards` / `SummaryCard`** (escolhida): o aspeto do
   Ifanalysis (ícone com tom, cartão-link) com a barra de atenção do Faturómetro,
   nas cores do Wattómetro.
2. Reaproveitar `.action` de Início: é uma lista vertical de linhas, não uma
   grelha de resumo; misturar os dois papéis tornaria Início mais difícil de mudar.
3. Só reordenar as secções: não dá a visão de relance nem os atalhos.

## Consumo (primeira página)

Seletor «Consumos de» antes dos cartões (já está). Cartões:

| Cartão | Valor | Detalhe | Leva a |
|---|---|---|---|
| Fatura prevista de «mês» | € (ou kWh sem tarifário) | já gasto em N dias | `#previsao` |
| Consumo base | W | ≈ € por ano (ou típico de N noites) | `#consumo-base` |
| Últimos 12 meses | kWh (soma dos quartos de hora mostrados) | em N dias, se menos de um ano | `#consumo-grafico` |
| Fora do habitual | n dias (atenção se > 0) / «Nada» | o dia mais recente | `#fora-do-habitual` |

Nas secções sai o valor grande (`p.big`) da previsão e do consumo base.
