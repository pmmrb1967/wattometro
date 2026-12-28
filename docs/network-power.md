# Potência: tarifa de acesso às redes e desconto da tarifa social

Consultado em **2026-12-28**. Dados usados pela app: `src/data/network-power.json` (Portugal continental, BTN, sem IVA).

## Atualização automática

`pnpm erse:network` (`scripts/erse-network.ts`) lê a [página de tarifas da ERSE](https://www.erse.pt/atividade/regulacao/tarifas-e-precos-eletricidade/), encontra os ficheiros Excel "Quadros de Tarifas Energia Elétrica vigentes a partir de…" e atualiza o JSON. O workflow `erse-sync.yml` corre-o todas as segundas-feiras com as ofertas e, se houver valores novos, faz o commit e publica a app.

- Folhas lidas: "Tarifas Acesso" (BTN ≤ 20,7 kVA e > 20,7 kVA) e "Tarifa Social Acesso" ("Desconto tarifa social em BTN").
- Nada é adivinhado. Há erro, e nada muda, se faltar um escalão, os preços não subirem com o escalão, um valor passar para menos de metade ou mais do dobro, ou o desconto por kWh não for igual em todas as opções.
- Uma tabela a meio do ano sem alterações nestes valores (outubro de 2026) não entra.
- Se o ano começar sem a tabela nova, o workflow falha e o Início avisa.

## Descontos da tarifa social no tarifário

`socialUpdates` (`src/domain/network-power.ts`): quando uma tabela entra em vigor, um tarifário com os descontos (€/dia e €/kWh) exatamente iguais aos da tabela anterior continua a partir desse dia com os novos. A app grava-o quando se abre (`src/app/tariff-updates.ts`) e o Início mostra os valores antigos e novos, com "Anular". Anular grava um tarifário com os valores antigos nesse mesmo dia, por isso nenhum aparelho volta a fazer a alteração. Os preços do comercializador nunca mudam sozinhos.

## Fontes

- **2026:** Diretiva ERSE n.º 10/2025, páginas 22 (acesso às redes) e 58 (desconto da tarifa social): <https://www.erse.pt/media/lamnmp31/diretiva-erse-10-2025-tep-se-2026.pdf>
- **2027:** Diretiva ERSE n.º 7/2026, páginas 21, 22 e 58, com efeitos desde 1 de janeiro de 2027: <https://www.erse.pt/media/m12pdhw4/diretiva-erse-7-2026-tep-se-2027.pdf>

Os Excel dos dois anos dão os mesmos valores (lidos por `pnpm erse:network` a 2026-12-28).

## Valores (€/dia)

| kVA | Redes 2026 | Redes 2027 | Desconto social 2026 | Desconto social 2027 |
|---|---|---|---|---|
| 1,15 | 0,0573 | 0,0539 | 0,0361 | 0,0366 |
| 2,3 | 0,1145 | 0,1079 | 0,0722 | 0,0734 |
| 3,45 | 0,1718 | 0,1618 | 0,1083 | 0,1100 |
| 4,6 | 0,2291 | 0,2157 | 0,1444 | 0,1467 |
| 5,75 | 0,2864 | 0,2697 | 0,1806 | 0,1834 |
| 6,9 | 0,3436 | 0,3236 | 0,2166 | 0,2201 |
| 10,35 | 0,5154 | 0,4854 | — | — |
| 13,8 | 0,6872 | 0,6472 | — | — |
| 17,25 | 0,8591 | 0,8090 | — | — |
| 20,7 | 1,0309 | 0,9708 | — | — |
| 27,6 | 1,3248 | 1,2944 | — | — |
| 34,5 | 1,6560 | 1,6181 | — | — |
| 41,4 | 1,9872 | 1,9417 | — | — |

Desconto social na energia, igual em todas as opções: **0,0468 €/kWh** em 2026 e **0,0499 €/kWh** em 2027.

## Como a app os usa

`tariffAtTier` em `src/domain/contracted-power.ts` estima o contrato noutro escalão:

- **Termo de potência** = o do contrato − redes do escalão atual + redes do outro escalão. Supõe que a parte do comercializador não muda com o escalão. Confirmado num contrato real, em que a diferença entre 6,9 e 3,45 kVA é exatamente a das redes; outros comercializadores podem cobrar diferente, por isso é apresentado como estimativa e o utilizador pode escrever o preço.
- **Desconto social** = o do contrato × desconto do outro escalão ÷ desconto do escalão atual. Acima de 6,9 kVA não há tarifa social.
- **IVA:** 23 % em todo o termo. Até 3,45 kVA a parte das redes leva 6 % (`docs/electricity-vat.md`), por isso a poupança real ao descer para esses escalões é um pouco maior.

Antes, o preço vinha de uma oferta da ERSE com o mesmo termo de potência que o contrato: podia ser de outro comercializador, e sem nenhuma oferta igual não havia poupança.
