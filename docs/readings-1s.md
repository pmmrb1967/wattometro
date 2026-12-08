# Valores ao segundo (`readings_1s.data`)

Uma linha de `readings_1s` guarda um minuto de um canal de um aparelho. A coluna `data` é um BLOB binário com versão. O código que o lê e escreve é `src/lib/readings-1s.ts`, partilhado pelo servidor e pelo browser.

## Formato 1

| Bytes | Conteúdo |
|---|---|
| 0 | versão do formato (`1`) |
| 1–120 | 60 × **potência ativa** (W), int16 little-endian |
| 121–240 | 60 × **potência não ativa** `sqrt(S² − P²)` (VAr, sem sinal), int16 little-endian |
| 241–360 | 60 × **tensão** (decivolts, ex.: `2312` = 231,2 V), int16 little-endian |

- Total: **361 bytes** por minuto (≈ 0,5 MB por dia; ≈ 47 MB em 90 dias de retenção).
- A posição `i` de cada série é o segundo `i` do minuto (`ts + i`), com `ts` múltiplo de 60.
- **Segundo em falta:** `-32768` (`0x8000`). Nunca é zero: zero é uma medição válida.
- Valores válidos: −32767 a 32767. A potência ativa pode ser negativa (pinça invertida ou energia devolvida).

## Tomadas e circuitos

Nas tomadas e circuitos (qualquer dispositivo que não seja a casa inteira: `src/domain/device-role.ts`) o servidor **não guarda os valores ao segundo de um minuto estável**, em que a potência ativa variou no máximo 5 W (`STEADY_W`, `server/src/ingest.ts`). Fica só a linha do minuto, com o pico aparente; a app desenha esse minuto à sua potência média (`GET /v1/power/minutes` dá `[ts, pico, média]`). É a maior parte do dia de uma tomada: medido a 7–8/12/2026, a da cozinha esteve a 0 W em 100 % dos minutos e a do aquecedor em 95 %. Os minutos em que a potência mexeu (ligar, desligar, um ciclo) guardam-se inteiros, e é deles que a confirmação dos aparelhos precisa. Os da casa inteira guardam-se sempre: é deles que a app reconhece os aparelhos.

Desde o `plug-0.3.0` o próprio script da tomada já não envia os valores ao segundo de um minuto estável (a mesma tolerância de 5 W), só o minuto com o pico aparente em `sx`; e, com a tomada parada (todos os minutos à espera com pico ≤ 5 W), junta os minutos e envia-os de 5 em 5 minutos em vez de minuto a minuto (`shelly/wattometro-plug.js`; `docs/shelly.md`, «O script das tomadas»). As linhas guardadas são as mesmas; o que baixa são os pedidos e o tráfego.

As tomadas e circuitos têm também retenção própria, mais curta (`PLUG_RETENTION_1S_DAYS` e `PLUG_RETENTION_1M_DAYS` em `server/wrangler.toml`): **30 dias** de valores ao segundo e **12 meses** de minutos. Os quartos de hora e os dias ficam para sempre, como os da casa.

## Porquê estas grandezas

Para a deteção de aparelhos (Fase 8):
- **Potência ativa** com resolução de 1 W: os saltos que interessam são de dezenas de watts.
- **Potência não ativa** em vez do fator de potência: o FP da casa toda com 1 % de resolução esconde 70–145 VAr com 2 kW de base; a grandeza derivada no script a partir dos valores decimais tem resolução de ~1 VAr.
- **Tensão:** para normalizar a potência a 230 V (uma resistência de 2000 W consome ~9 % mais a 240 V do que a 230 V).

## Versões

Um formato novo recebe o número seguinte no byte 0. O descodificador continua a ler todas as versões anteriores (os dados ficam 90 dias, 30 nas tomadas; as assinaturas de calibração não expiram).
