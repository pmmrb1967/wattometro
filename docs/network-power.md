# Potência: tarifa de acesso às redes e desconto da tarifa social

Consultado em **2026-12-28**. Dados usados pela app: `src/data/network-power.json` (Portugal continental, BTN, sem IVA). Rever todos os anos em dezembro, quando a ERSE publicar a diretiva do ano seguinte.

## Fontes

- **2026:** Diretiva ERSE n.º 10/2025, páginas 22 (acesso às redes) e 58 (desconto da tarifa social): <https://www.erse.pt/media/lamnmp31/diretiva-erse-10-2025-tep-se-2026.pdf>
- **2027:** Diretiva ERSE n.º 7/2026, páginas 21, 22 e 58, com efeitos desde 1 de janeiro de 2027: <https://www.erse.pt/media/m12pdhw4/diretiva-erse-7-2026-tep-se-2027.pdf>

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

## Como a app os usa

`tariffAtTier` em `src/domain/contracted-power.ts` estima o contrato noutro escalão:

- **Termo de potência** = o do contrato − redes do escalão atual + redes do outro escalão. Supõe que a parte do comercializador não muda com o escalão. Confirmado num contrato real, em que a diferença entre 6,9 e 3,45 kVA é exatamente a das redes; outros comercializadores podem cobrar diferente, por isso é apresentado como estimativa e o utilizador pode escrever o preço.
- **Desconto social** = o do contrato × desconto do outro escalão ÷ desconto do escalão atual. Acima de 6,9 kVA não há tarifa social.
- **IVA:** 23 % em todo o termo. Até 3,45 kVA a parte das redes leva 6 % (`docs/electricity-vat.md`), por isso a poupança real ao descer para esses escalões é um pouco maior.

Antes, o preço vinha de uma oferta da ERSE com o mesmo termo de potência que o contrato: podia ser de outro comercializador, e sem nenhuma oferta igual não havia poupança.
