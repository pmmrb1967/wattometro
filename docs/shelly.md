# Shelly — o que o Wattómetro usa

> **Estado:** o que está abaixo vem da documentação oficial da Shelly, consultada a **2026-10-22**. O Shelly EM Gen3 está a funcionar desde **2026-10-24**: os pontos marcados com ☑ foram confirmados no aparelho (respostas reais em `fixtures/private/`), e os marcados com ☐ ainda estão por confirmar.

## Modelo

- **Shelly EM Gen3** (monofásico, 2 canais de medição, 1 pinça de 50 A incluída; pinça de 120 A opcional). Encomendado em 2026-10-22.
- O Shelly EM de 1.ª geração **não serve**: não corre scripts.
- ☑ Confirmado no aparelho a **2026-10-24** (`Shelly.GetDeviceInfo`): `model` **`S3EM-002CXCEU`**, `gen` 3, `app` `EMG3`, firmware de fábrica `1.6.99` (o próprio aparelho indica a `2.1.0` como versão estável disponível).
- ☑ A pinça de 50 A já vem configurada nos dois canais: `EM1.GetConfig` → `"ct_type": "50AEMG3"`, `"reverse": false`. Não é preciso escolher nada; só muda com a pinça opcional de 120 A.
- `switch:0` é um **contacto seco** (relé sem tensão própria) para comandar um aparelho externo, por exemplo um contactor. Sem nada ligado aos seus terminais, "Ligar"/"Desligar" na app não liga nem desliga nada na casa. Por omissão arranca desligado (`initial_state: "off"`). O Wattómetro não o usa (o corte de potência fica para a Fase 4).

Fonte: <https://shelly-api-docs.shelly.cloud/gen2/Devices/Gen3/ShellyEMG3>

- Componentes: `em1:0`, `em1:1` (medições), `em1data:0`, `em1data:1` (contadores de energia), `switch:0` (contacto seco), até 10 scripts.

## Medições — `EM1.GetStatus`

Fonte: <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EM1>

| Campo | Unidade | Uso no Wattómetro |
|---|---|---|
| `voltage` | V | tensão ao segundo (dV) e mín./méd./máx. por minuto |
| `current` | A | não usado (redundante com `aprt_power`/`voltage`) |
| `act_power` | W | potência ativa ao segundo; méd./mín./máx. por minuto |
| `aprt_power` | VA | potência não ativa ao segundo: `round(sqrt(max(S² − P², 0)))` calculada no script com os valores decimais |
| `pf` | — | não usado ao segundo (resolução insuficiente; ver abaixo); o FP do minuto é `ΣP / ΣS` |
| `freq` | Hz | não usado |
| `errors`, `flags` | — | ☐ a enviar numa versão futura (ex.: `overvoltage`) |

Todos os valores podem ser `null`. Exemplo da documentação: `{"id":0,"voltage":236.1,"current":4.029,"act_power":951.2,"aprt_power":951.9,"pf":1,"freq":50,"calibration":"factory"}`.

- **A potência reativa não vem diretamente.** A grandeza derivada `sqrt(S² − P²)` é a potência *não ativa* (reativa + distorção), **sem sinal**: não distingue cargas indutivas de capacitivas.
- ☑ **Cada valor é uma medição sobre uma janela de ~1 s (média/RMS), não uma amostra instantânea.** Teste de 2026-10-25 (firmware 2.1.0): uma chaleira de ~1600 W ligada e desligada 3 vezes, com `EM1.GetStatus` lido durante 4 min (só ~1 leitura a cada 1–2 s nesse dia). Em 2 das 6 transições apareceu um valor intermédio: ao ligar `act_power` 684 W com `aprt_power` 1249 VA e 5,47 A (antes ~150 W / 1,1 A, depois ~1610 W / 7,1 A); ao desligar 392 W com 1,98 A. Uma amostra instantânea daria um salto limpo; as frações diferentes de P, S e I no mesmo valor mostram que cada grandeza é calculada sobre a janela (P médio, I RMS). Nas outras 4 transições o segundo intermédio caiu entre leituras. Consequência: um pico mais curto do que 1 s (arranque de um motor) aparece diluído na média do segundo; `power_max_w` e `apparent_max_va` são máximos de médias de 1 s, não picos instantâneos.
- ☑ **O valor muda uma vez por segundo**, a meio do segundo do relógio do aparelho: medido a 2026-10-24, firmware 2.1.0, com `EM1.GetStatus` lido ~8×/s durante 60 s. Houve 57 mudanças; o intervalo entre mudanças teve mediana de 1,004 s (p10 0,91 s, p90 1,07 s) e as mudanças caíram entre 0,42 e 0,59 s depois do segundo certo. O script lê a cada segundo, por isso cada valor ao segundo é uma leitura nova (salvo alguma repetição ou falha quando o temporizador e a atualização coincidem).

## Energia — `EM1Data.GetStatus`

Fonte: <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EM1Data>

- `total_act_energy` (Wh) e `total_act_ret_energy` (Wh, energia devolvida). Os totais são gravados na memória flash.
- O Wattómetro calcula a energia do minuto como `floor(total no fim) − floor(total no início)`: cada minuto é inteiro em Wh e a soma dos minutos é exatamente a diferença do contador, sem acumular arredondamentos. Se o contador descer (reposição), o minuto conta só `floor(total)`.
- ☑ Resolução: duas casas decimais (ex.: `467.01`).
- ☑ **O total só muda uma vez por minuto**, cerca de **1,2 s depois** do minuto certo do relógio do aparelho (medido a 2026-10-24, firmware 2.1.0: lido a cada 0,5 s, mudou às hh:mm:01,2–01,3). Com o script 0.2.0, que lia o total ao segundo :00, a leitura apanhava às vezes o valor antes da mudança e às vezes depois, e a energia saltava entre minutos (0, 12 e 6 Wh a ~345 W constantes). O total do dia estava certo, mas o de cada minuto não. A partir do **0.2.1**, o script fecha o minuto ao :00 e só lê a energia dele 5 s depois (`COUNTER_SETTLE`).

## Registo interno — `EM1Data.GetRecords` / `GetData`

Fontes, consultadas a 2026-10-25:
- <https://kb.shelly.cloud/knowledge-base/shelly-em-gen3>: "Data logs stored on device for up to 10 days of minute data records" (características) e "At least 10 days of 1 min data resolution" (especificações); "JSON format export through RPC"; flash de 8 MB.
- <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EM1Data>: `GetRecords {id, ts}` lista os blocos guardados (`ts`, `period`, `records`); `GetData {id, ts, end_ts}` devolve os registos por partes (`keys`, `data[{ts, period, values}]`, `next_record_ts` quando há mais); CSV em `http://<ip>/em1data/<id>/data.csv?ts&end_ts`. A API não diz quanto tempo fica guardado.

Visto no aparelho a 2026-10-25 (firmware 2.1.0):
- ☑ Um registo por minuto (`period` 60) e por canal, guardado pelo próprio Shelly, mesmo sem script e sem internet. Desde a instalação (24/10, 14:38 UTC) estão lá todos os minutos.
- ☑ Chaves: `total_act_energy` (Wh do minuto, 4 casas decimais), `total_act_ret_energy`, `lag_react_energy`, `lead_react_energy`, `max/min_act_power` (W), `max/min_aprt_power` (VA), `max/min/avg_voltage` (V), `max/min/avg_current` (A).
- ☑ Não tem os valores ao segundo nem o fator de potência; o Wattómetro estima-o com `P / (V × I)` médios.
- ☑ Cada `GetData` devolve ~28 minutos: 10 dias são ~500 pedidos.
- ☑ Os minutos em que o relógio do Shelly estava errado (noite de 24 para 25/10) também faltam no registo.
- ☑ Quantos dias cabem de facto: **~7 dias**, não os 10 anunciados. A 2026-11-04 às 11:30 UTC, `GetRecords` dava um só bloco por canal, de 28/10 às 06:00 UTC (10 410 minutos, 7,2 dias), com o Shelly instalado desde 24/10: os minutos mais antigos já tinham sido apagados, à hora certa.

Uso, sem valores ao segundo e com o pico aparente em `sx`; cobre falhas do D1 ou da internet até ~7 dias (a fila em RAM do script só cobre ~30 min):
- **O script (0.4.1+)** preenche sozinho: depois do arranque, de uma falha de envio e de hora a hora, pede ao servidor a lacuna mais antiga desde onde já verificou (`GET /v1/ingest/missing?limit=1`; lê poucas linhas, salvo a primeira depois do arranque, que olha 10 dias para trás, mais do que o registo guarda). Com a fila vazia, vê em `EM1Data.GetRecords` onde o registo começa (salta o que for mais antigo), lê **10 minutos de cada vez** (`EM1Data.GetData`, com ≥ 10 KB livres) e envia-os no segundo seguinte, já sem a resposta do registo em memória. Minutos que nem o registo tem são saltados. Com o relógio do Shelly corrigido pelo do servidor (`clockOffset`), não preenche: o registo usa a hora do aparelho.
- **`pnpm shelly:backfill`** (`scripts/shelly-backfill.ts`) faz o mesmo a partir do PC em casa, de uma vez.
- ☑ **Script 0.4.0 sem memória ao preencher (2026-11-17):** a internet falhou das 04:02 às ~10:47 UTC. O 0.4.0 pedia ao registo a lacuna inteira (386 minutos; o Shelly devolve 29 registos, ~2,8 KB de JSON) e enviava a partir da resposta, com ela ainda em memória: o script parava (`"errors":["out_of_memory"]`, reproduzido no aparelho com `Script.Eval`). O agendamento voltava a arrancá-lo a cada 5 minutos, enviava o minuto em curso e parava outra vez: das 10:47 às 14:45 chegou 1 minuto em cada 5 e a lacuna nunca foi preenchida (recuperada com `pnpm shelly:backfill`). Com a fila vazia, o 0.4.0 usava 7,6–10,9 KB (mais do que os ~7 KB do 0.3.0), e uma leitura de 10 minutos dá ~1,1 KB de JSON. O simulador dos testes passou a guardar a resposta do registo enquanto corre a callback (~3 bytes por byte de JSON) e reproduz a falha com o 0.4.0.
- ☐ Memória ao preencher com o 0.4.1 no aparelho real: ver `mem_peak` (`Script.GetStatus`) no próximo preenchimento.

## Hora — `Sys.GetStatus`

Fonte: <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Sys/>

- `unixtime`: segundos UTC, **`null` até sincronizar por NTP**. O script não regista nada sem hora.
- `uptime`: "Time in seconds since last reboot". A partir da versão 0.2.0 o script envia `b = unixtime − uptime` (hora do arranque), calculada uma vez; o servidor usa-a para detetar falhas de energia (`docs/voltage.md`).
- `ram_size`, `ram_free`: memória do aparelho.
- **Mudança da hora (2026-10-25, firmware 2.1.0):** entre as 00:00 e as 02:04 UTC (a hora repetida, 01:00–02:00 em Lisboa, duas vezes) chegaram só 4 dos ~124 minutos, sem reinício e com o script sempre a correr. A explicação mais provável, por confirmar em março: durante a hora ambígua o `unixtime` ficou uma hora adiantado e o servidor descartou os minutos como "do futuro" (tolerância de 120 s, `server/src/ingest.ts`). A partir do script 0.3.2, cada resposta de `/v1/ingest` leva a hora do servidor (`now`); se o relógio do Shelly estiver desviado mais de 60 s, o script soma o desvio até o relógio do aparelho saltar (acertou-se sozinho) ou a resposta seguinte dizer que já está certo. Também escreve na consola os minutos rejeitados pelo servidor. A verificar em 2026-03-29 (hora de verão).

## Scripts

Fontes:
- <https://shelly-api-docs.shelly.cloud/gen2/Scripts/APIs/Shelly/>
- <https://shelly-api-docs.shelly.cloud/gen2/Scripts/APIs/Timer/>
- <https://shelly-api-docs.shelly.cloud/gen2/0.14/Scripts/ShellyScriptLanguageFeatures/> (limites; a página da versão atual não abriu na consulta)
- <https://shelly-forum.com/thread/23294-too-many-calls-in-progress/>

- `Shelly.getComponentStatus(tipo, id)` lê o estado sem gastar um pedido RPC; `Shelly.call(método, params, callback)` faz pedidos RPC.
- `Timer.set(período_ms, repetir, callback)`.
- **Limites por script:** 5 temporizadores, 5 subscrições de eventos, 5 de estado, **5 pedidos RPC em curso** (exceder aborta o script).
- O interpretador atual (firmware 1.x) é baseado em Espruino; sem classes ES6, sem promessas/async, sem *hoisting*. O script usa JavaScript conservador.
- ☑ **Memória de um script: ~25 KB no total** (`mem_free` = 25 200 com o script parado; EM Gen3, firmware 2.1.0, 2026-10-24). Com a fila vazia, o script usa ~7 KB. Cada minuto na fila ocupa ~1,2 KB com os valores ao segundo e ~0,3 KB só com o resumo. **Um envio precisa, no pico, de ~3,3 KB mais 4 × o tamanho do corpo** (picos de 15,5, 20,3 e 24,7 KB com envios de 1, 2 e 3 minutos).
- ☑ Com o script 0.2.1, um corte de internet simulado esgotou a memória ao fim de ~6 minutos: na tentativa de enviar 4 minutos de uma vez, o script parou (`"errors":["out_of_memory"]`) e só voltaria a correr com um reinício. A proteção por memória livre não atuou, porque o pico acontece só durante o envio.
- ☑ **Script 0.3.0:** cada envio é dimensionado à memória livre nesse momento (`(mem_free − 6000) / 4` bytes, no máximo 2200); abaixo de 8000 bytes livres descartam-se primeiro os valores ao segundo dos minutos mais antigos e depois os minutos mais antigos. Num corte simulado de 25 minutos no aparelho, o pico foi de 21,3 KB, a memória livre nunca baixou de 7,9 KB, e os 25 minutos chegaram ao servidor em 4 envios, 15 s depois de a ligação voltar (só o último manteve os valores ao segundo). Cabem ~30 minutos de corte sem perder minutos; num corte mais longo perdem-se os mais antigos (a E-Redes continua a ter a energia para a fatura).
- ☑ **Rede de segurança:** `pnpm shelly:install` cria um agendamento (`Schedule.Create`, `"0 */5 * * * *"`) que chama `Script.Start` a cada 5 minutos. Arrancar um script que já corre não o reinicia (`{"was_running": true}`), por isso só tem efeito se o script tiver parado. Os testes (`shelly/wattometro.test.ts`) simulam este modelo de memória e falham se o script passar dos 25,2 KB.

Fonte do agendamento: <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Schedule> (cron com segundos; até 20 agendamentos e 5 chamadas por agendamento).

## Pedidos HTTP — `HTTP.Request`

Fonte: <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/HTTP>

- Parâmetros: `method`, `url`, `body`, `headers` (máx. 15, cada valor até 1024 bytes), `timeout` (s, defeito 15), `ssl_ca`.
- **HTTPS:** com `ssl_ca` omitido usa o `ca.pem` incluído no firmware. ☑ Funciona com `app.wattometro.workers.dev` (envios desde 2026-10-24).
- **Tamanho máximo do pedido: 8192 bytes** (URL + cabeçalhos + corpo). Por causa da memória (ver "Scripts"), o script 0.3.0 limita o corpo a 2200 bytes. ☑ Tamanhos reais: ~975–1040 bytes para um minuto com os valores ao segundo; ~100 bytes por minuto só com o resumo (mais ~80 do cabeçalho do pedido).
- Resposta: `code`, `message`, `headers`, `body`.

## Configuração — `KVS`

Fonte: <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/KVS>

- Chave até 42 caracteres, valor até 253, até 50 chaves.
- Chaves usadas: `wattometro.url`, `wattometro.token`, `wattometro.channel` (EM) e `wattometro_url`, `wattometro_token`, `wattometro_seconds` (tomadas: o firmware 2.2.0 recusa pontos, ver «Tomadas»).
- **No EM Gen3 (firmware 2.1.0) o KVS esvazia-se em cada reinício** — medido a 2026-10-25: depois de uma falha de luz, e outra vez com `Shelly.Reboot`, `KVS.GetMany` respondeu `{"items":[],"total":0}`, embora `kvs_rev` em `Sys.GetStatus` se mantivesse (9). O código dos scripts e os agendamentos sobrevivem. Não encontrei este comportamento descrito na documentação nem em relatos públicos; a causa não está confirmada.
- Consequência: o script 0.3.0 arrancou sem URL nem token e não enviou nada durante 2 h (perdeu 129 minutos, das 21:47 às 23:57 de 2026-10-24). A partir do 0.3.1, `pnpm shelly:install` escreve também o URL e o token na cópia do script que envia para o Shelly (`INSTALLED`, `scripts/shelly/embed.ts`; vazio no repositório), usada quando o KVS não os tem. Verificado com um reinício: voltou a enviar sozinho.

## Autenticação (palavra-passe local)

Fonte: <https://shelly-api-docs.shelly.cloud/gen2/General/Authentication> (consultada a 2026-10-24).

- Define-se na página web do Shelly, em **Settings → Authentication** ("Enable password protected device"); o utilizador é sempre `admin`. Confirmado no aparelho (firmware 2.1.0). Não protege o script nem os envios para o Wattómetro, só o acesso pela rede local.
- Os pedidos sem autenticação recebem **401** com `WWW-Authenticate: Digest qop="auth", realm="<id do aparelho>", nonce="<base64>", algorithm=SHA-256`.
- Por RPC, o pedido repete-se com um objeto `auth`: `realm`, `username: "admin"`, `nonce` (texto desde o firmware 2.0.0; número antes), `cnonce` (número aleatório), `nc` (`"00000001"`), `algorithm: "SHA-256"` e `response = SHA256(ha1:nonce:nc:cnonce:auth:ha2)`, com `ha1 = SHA256(admin:realm:password)` e `ha2 = SHA256(dummy_method:dummy_uri)`.
- O `curl` do Git para Windows (Schannel) não consegue fazer este digest SHA-256: `scripts/shelly/rpc.ts` faz-o em Node. `pnpm shelly:install` lê `SHELLY_HOST` e `SHELLY_PASSWORD` do `.env` (ver `.env.example`).

## Instalação no quadro

O que a folha para o eletricista (Definições → Dispositivos → Instalar um Shelly, `src/app/ShellySetup.tsx`) e a verificação da instalação (`src/domain/install-check.ts`) usam. Consultado a **2026-10-29**.

- **Pinça só no condutor de fase.** No neutro, ou à volta da fase e do neutro juntos, a corrente que entra e a que sai anulam-se e a leitura fica perto de 0. A tensão de referência (terminal L) deve vir da mesma fase que a pinça mede. Fonte: Shelly, «Troubleshooting Inaccurate Measurements on Shelly EM/3EM Devices» (alterado a 2025-07-28), <https://allterco.freshdesk.com/en/support/solutions/articles/103000359876-troubleshooting-inaccurate-measurements-on-shelly-em-3em-devices>
- **Sentido K → L.** Potência negativa num canal com consumo quer dizer pinça ao contrário (seta contra o sentido da corrente). Corrige-se virando a pinça ou com a opção de inverter o sentido na interface web; depois as leituras ficam positivas. Mesma fonte.
- **`reverse` em `EM1.SetConfig`:** «Reverse CT measurement direction of active power and energy for the EM1 component»; mudar exige reinício. Fonte: <https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EM1>
- **Calha DIN e eletricista qualificado:** guia de utilização e segurança do Shelly EM Gen3 (que vem na caixa). A folha remete para esse guia em vez de copiar as regras de ligação.
- **Limiar de «quase nada» (10 W):** juízo do Wattómetro, não valor de referência: uma casa com o router e o frigorífico ligados gasta mais. Por isso a mensagem também admite «a casa não tem mesmo nada ligado». Com painéis solares a injetar, a potência negativa é normal e a mensagem di-lo.

## Tomadas — Shelly Plug M Gen3

Duas tomadas instaladas a **2026-12-06**: uma no aquecedor (1500 W, resistivo, interruptores e termóstato mecânicos) e outra numa tomada da cozinha para os aparelhos esporádicos (torradeira, airfryer, Bimby, batedeira). Respostas reais em `fixtures/private/shelly/plug-m-gen3-*/`. Fonte geral: <https://www.shelly.com/blogs/documentation/shelly-plug-m-gen3> (consultada a 2026-12-05).

- ☑ `Shelly.GetDeviceInfo`: `model` **`S3PL-30110EU`**, `gen` 3, `app` `PlugMG3`. De fábrica: firmware `1.8.99`, Matter ligado, sem palavra-passe, nuvem Shelly desligada.
- ☑ Atualizadas para a **2.2.0** com `Shelly.Update {stage: "stable"}` (à primeira as duas reiniciaram sem mudar de versão; à segunda ficaram na 2.2.0).
- ☑ **Matter desligado** (`Matter.SetConfig {config: {enable: false}}`, pede reinício): com o Matter ligado a tomada não corre scripts (página do produto, acima). Não havia nenhuma app associada (`num_fabrics: 0`).
- ☑ Palavra-passe definida com `Shelly.SetAuth` (`ha1 = SHA256(admin:<id>:<password>)`), a mesma do EM (`SHELLY_PASSWORD`).
- ☑ `Switch.GetConfig`: `current_limit` **13 A**, `power_limit` **3000 W**, `voltage_limit` 280 V, `initial_state: "match_input"`. A página do produto diz 13 A e 3000 W só para cargas resistivas.
- Componentes: `switch:0` (relé com medição), `plugs_ui` (anel de luz, por omissão a indicar a potência), `ble`, `matter`, `sys`.

### `Switch.GetStatus` (firmware 2.2.0)

`{"id":0,"source":"init","output":true,"apower":1440.6,"voltage":228.4,"freq":50.1,"current":6.29,"aenergy":{"total":161.79,"by_minute":[23914.95,24330.863,23914.95],"minute_ts":1796574300},"ret_aenergy":{…},"counts":{"on_time":2190,…,"on_above_thr":390,…},"temperature":{"tC":49.2,"tF":120.6}}`

| Campo | Unidade | Uso no Wattómetro |
|---|---|---|
| `apower` | W | potência ativa ao segundo; méd./mín./máx. por minuto |
| `voltage` | V, com décimas | tensão ao segundo (dV); **não** entra na qualidade da tensão (é a da tomada, depois da queda na instalação) |
| `current` | A, 3 casas decimais | potência aparente `S = V × I`, e daí a não ativa `√(S² − P²)` (a tomada não dá a aparente) |
| `aenergy.total` | Wh | energia do minuto: `floor(total no fim) − floor(total no início)`, como no EM |
| `aenergy.by_minute` | **mWh** | não usado: o primeiro valor é o minuto anterior completo, `minute_ts` o início do minuto em curso |
| `temperature.tC` | °C | não usado (candidato a aviso com cargas longas) |
| `counts` | s | novo na 2.2.0: segundos ligada e acima de um limiar; não usado |

Medido a **2026-12-06** com o aquecedor (210 leituras de 2 em 2 s, `heater-5min.2026-12-06.json`):
- ☑ **O total de energia avança a cada segundo**, em degraus de ~0,416 Wh (no EM só muda uma vez por minuto). Por isso o script lê-o logo no primeiro segundo do minuto seguinte (`COUNTER_SETTLE = 0`), sem os 5 s de espera do EM.
- ☑ `by_minute` está em mWh: 24 331 mWh ≈ 1450 W × 60 s (24,2 Wh). Oscila entre 23,9 e 24,3 Wh pelos degraus; a soma acerta.
- ☑ Aquecedor: 1472 W ao ligar, ~1445 W depois de aquecer; 6,3 A. **`V × I` ficou 0,2–0,3 % abaixo de `P`** em todas as leituras (FP calculado 1,002–1,003), por isso a potência não ativa de uma carga resistiva dá 0.
- ☑ A tensão desceu de 233,1 V para ~228,5 V com o aquecedor ligado (6,3 A): cerca de 0,7 Ω até à tomada. A temperatura interna da tomada subiu de 44 para 49 °C em 6 min.
- Sem registo interno de minutos (o EM guarda ~7 dias): com a internet em baixo, só fica o que couber na fila do script.

### O script das tomadas

`shelly/wattometro-plug.js` (`plug-0.3.0`): a fila, o envio e o acerto do relógio do `wattometro.js`, sem o preenchimento pelo registo interno e sem a hora de arranque (as falhas de luz são do Shelly do quadro). Configuração no KVS: `wattometro_url`, `wattometro_token` e `wattometro_seconds` (`false` envia só o resumo do minuto, com o pico aparente em `sx`).

- ☑ **O firmware 2.2.0 da tomada recusa chaves do KVS com pontos** (2026-12-07): `KVS.Set` com `wattometro.url` responde «keys with dots are not supported!»; `wattometro_url` e `wattometro-url` são aceites. O `plug-0.1.0` lia `wattometro.*` e funcionou na mesma, com o endereço e o token gravados na cópia do script (`INSTALLED`); o `plug-0.1.1` usa `wattometro_*`. A enviar desde 2026-12-07 às 17:19 UTC.
- ☑ Memória do script na tomada (`Script.GetStatus`, 2026-12-07, primeiros minutos): `mem_used` + `mem_free` ≈ 25,2 KB, como no EM; pico 15,1 KB na cozinha (com os valores ao segundo) e 13,5 KB no aquecedor. O EM Gen3 (2.1.0) aceita os pontos e mantém as suas chaves; se um dia as recusar, `pnpm shelly:install` avisa e continua, porque o script tem os valores na cópia. Escolhido pelo utilizador a 2026-12-07: valores ao segundo **só na cozinha** (para reconhecer os aparelhos); o aquecedor envia só o minuto (~47 MB de D1 poupados em 90 dias). Até ao `plug-0.1.1` o script nunca ligava nem desligava a tomada; desde o `plug-0.2.0` cumpre as ordens da app (abaixo, «Ligar e desligar»), sem decidir nada.

- **Menos envios (`plug-0.3.0`, 2026-12-08):** um minuto estável (potência ativa a variar ≤ 5 W, `STEADY_W`, a mesma tolerância do servidor) vai sem os valores ao segundo, com o pico aparente em `sx`. Com a tomada parada (todos os minutos na fila com pico ≤ 5 W, `IDLE_W`), os minutos esperam e vão juntos **de 5 em 5 minutos** (`IDLE_EVERY`); um minuto com consumo, uma mudança do relé ou uma ordem cumprida ainda não comunicada faz enviar logo, com os minutos à espera. Uma tomada parada passa de 1 440 para ~290 pedidos por dia; a app só a dá como sem dados ao fim de 7 min (`PLUG_STALE_SECONDS`, `src/app/Home.tsx`). Custo: uma ordem para uma tomada parada (ligar o que a app cortou, ou o botão Ligar) espera até 5 min; uma tomada a gastar continua a receber as ordens no minuto seguinte, por isso o corte automático não fica mais lento.

`pnpm shelly:install --host <ip> --token-var <VARIÁVEL do .env> [--no-seconds]` escolhe o script pelo aparelho: `em1:0` → `wattometro.js`; `switch:0` com `apower` → `wattometro-plug.js` (`scripts/shelly/install-args.ts`).

### Ligar e desligar

Desde o `plug-0.2.0` (decidido pelo utilizador a 2026-12-08). A app não chega à tomada: as ordens vão na **resposta ao envio de cada minuto** (`POST /v1/ingest`, formato 1 sem mudanças: um script antigo ignora o campo).

- O script diz em cada envio se o relé está ligado (`o`, de `Switch.GetStatus` → `output`) e o número da última ordem que cumpriu (`k`). A resposta traz `cmd: {id, on}` enquanto houver uma ordem por cumprir (`device_commands`, migração 0036, uma por dispositivo, a mais recente). O script aplica cada `id` **uma só vez** (`Switch.Set`) e guarda-o no KVS (`wattometro_cmd`): depois de reiniciar não repete uma ordem antiga, e um botão carregado na própria tomada nunca é desfeito pela app.
- **A pedido** (Agora → Tomadas e circuitos, `POST /v1/devices/:id/switch`): qualquer tomada ou circuito com o `plug-0.2.0`. Uma tomada marcada "não deve ser interrompida" (Definições → Dispositivos, com uma nota como "arca congeladora") pede confirmação antes de desligar, só quando está a gastar (o último minuto a 30 W ou mais; desde 2026-12-13, porque a cozinha vazia perguntava por "um aparelho" ligado), com a potência no texto.
- **Automático** (`server/src/shed.ts`), só nas tomadas marcadas "pode ser desligada automaticamente" (nunca numa marcada "não interromper"; a cozinha não está marcada): quando um minuto do Shelly do quadro chega com pico acima de 1,2 × a potência contratada (onde o contador começa a contar para cortar, `src/data/power-trip.json`), a app manda desligar as marcadas que estão ligadas e a gastar, a que gasta mais primeiro, até o resto caber. Volta a ligar só o que ela própria desligou, pelo menos 5 min depois, uma por minuto, quando o pico dos últimos 5 min mais a potência da tomada no corte ficar abaixo de 90 % do limite. Uma tomada que o utilizador desligou na app não volta a ligar-se sozinha. Avisa pelo aviso "Potência perto do corte" (`docs/alerts.md`).
- **Demora:** a ordem chega com o envio seguinte da tomada, até ~1 min (até ~5 min numa tomada parada, desde o `plug-0.3.0`); o corte automático, até ~2 min depois do pico (o minuto do quadro fecha e chega; depois a tomada envia o seu). Pela curva do contador (`docs/contracted-power.md`), em 6,9 kVA a 1,5 × corta ao fim de ~167 s e a 2 × ao fim de ~62 s: chega para excessos moderados, não para um muito grande. Escolhido pelo utilizador a 2026-12-08 (opção a); o corte local pelo Shelly do quadro, sem internet, fica para uma fase seguinte (precisa de IP fixo nas tomadas e de memória no script do EM).
- Por confirmar: ☐ o estado do relé depois de a tomada reiniciar (falha de luz; a do aquecedor tem `initial_state: "off"`, lido a 2026-12-12, por confirmar na prática); ☐ a primeira ordem real em casa.

#### Canal rápido (WebSocket)

Decidido a 2026-12-13, depois do teste abaixo: cada tomada mantém aberto o seu **WebSocket de saída** (`Ws`, sem mudar o script) para `wss://app.wattometro.workers.dev/v1/plugs/link?token=…`. O pedido passa pelo Worker `app` até ao `api` (como o resto de `/v1`; confirmado com os dois Workers locais) e fica num **Durable Object por casa** (`server/src/plug-link/durable.ts`, classe `PlugLinks`, SQLite sem nada guardado), com a API de hibernação: sem duração paga enquanto espera.

- **Código próprio:** a tomada só consegue mandar o código no endereço (o firmware não manda cabeçalhos), por isso não é o do envio dos minutos: `POST /v1/devices/:id/link-token` gera um, mostrado uma vez, e guarda só o SHA-256 (`devices.link_token_hash`, migração 0041). Perdido, não mostra nem altera medições. Os Workers não têm registos ativos (`observability`), por isso o endereço não fica guardado.
- **Ordens:** `POST /v1/devices/:id/switch` grava a ordem como antes e manda `Switch.Set` pelo canal; com a resposta da tomada (até 3 s, `LINK_TIMEOUT_MS`) marca-a cumprida (como o `k` do script, para não voltar no envio seguinte nem desfazer um botão) e responde 200 `{done: true}`; sem canal, 202 e segue com o minuto, como antes. O corte automático (`shed.ts`) também tenta o canal. Medido localmente: 224 ms do pedido à resposta.
- **Relé:** quando a tomada diz que o relé mudou (botão, ou uma ordem), o objeto escreve `devices.relay_on` no D1. As medições que a tomada manda pelo canal são lidas e deitadas fora: os minutos continuam a ir por `/v1/ingest`.
- **Custo** (pelo teste): ~154 pedidos contados por dia e por tomada, ~0,2 GB-s; a ligação cai ~6 vezes por dia e volta em 6–30 s.
- Atrás de uma interface (`plug-link/link.ts`): fora da Cloudflare seria um servidor WebSocket normal. Sem o objeto (testes, modo local, demonstração), tudo segue com o minuto.
- Na app: Definições › Dados e Shelly › Dispositivos › (a tomada) › «Canal rápido» gera o código e mostra o endereço inteiro a pôr na tomada, uma vez. Em Agora, uma ordem cumprida pelo canal já volta com o relé no novo estado (a app lê as tomadas logo a seguir à ordem).
- Configurar uma tomada: `pnpm shelly:link --host <ip> --url-var <VAR>` (o endereço de «Canal rápido» no `.env`; recusa um endereço sem código verdadeiro) aponta o `Ws` para o canal, reinicia a tomada se o firmware o pedir e espera pela ligação; `--status` só mostra (o endereço sai sem o código). As duas tomadas ficaram assim a 2026-12-13 (cozinha `LINK_URL_KITCHEN`, aquecedor `LINK_URL_HEATER`): ligadas em 4–6 s depois do reinício, os relés como estavam, os minutos a chegar como antes. Na prática, «Desligar» e «Ligar» na cozinha mudaram logo (confirmado pelo utilizador).
- O `ws-probe` foi desmontado a 2026-12-14: Worker apagado, código tirado do repositório (fica no histórico do Git, até ao commit `6e0f2c3`) e variáveis tiradas do `.env`.

### Teste do WebSocket de saída

Em teste desde 2026-12-12 (pedido pelo utilizador): saber se o **WebSocket de saída** dos Shelly (`Ws`) permite ligar e desligar uma tomada em ~1 s, em vez de esperar pelo envio seguinte (até 1–5 min). A tomada abre a ligação para o servidor (sem problemas com o router) e o servidor chama `Switch.Set` por ela, sem passar pelo script.

O que diz a documentação (consultada a 2026-12-12):

- **Shelly** ([Ws](https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Ws), [Notificações](https://shelly-api-docs.shelly.cloud/gen2/General/Notifications), [Switch](https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Switch), [API `Shelly` dos scripts](https://shelly-api-docs.shelly.cloud/gen2/Scripts/APIs/Shelly)): a configuração tem só `enable`, `server` (`wss://` usa TLS) e `ssl_ca`; mudar pede reinício (`restart_required`). Canal RPC com "todas as funcionalidades" dos canais de entrada, e um estado completo (`NotifyFullStatus`) ao ligar. Nada documentado sobre autenticação da ligação de saída, um URL com parâmetros, nem forma de filtrar ou espaçar os `NotifyStatus` (o firmware envia-os; o `Switch` não tem limiar de notificação). O script não os controla: `Shelly.emitEvent` só acrescenta eventos, `addStatusHandler` só recebe, e não há cliente WebSocket nos scripts.
- **Cloudflare** ([preços](https://developers.cloudflare.com/durable-objects/platform/pricing/), [limites](https://developers.cloudflare.com/durable-objects/platform/limits/), [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), páginas de 13/11 a 11/12/2026): Durable Objects no plano gratuito, só com SQLite; por dia, 100 000 pedidos, 13 000 GB-s, 5 M linhas lidas e 100 000 escritas. As mensagens recebidas contam 20:1 como pedidos; as enviadas e os pings não contam; com a Hibernation API, o tempo a dormir não conta (uma mensagem acorda o objeto). Um objeto acordado 24 h a 128 MB gasta ~10 800 GB-s, por isso as mensagens não pedidas pesam pouco: mesmo uma por segundo nas duas tomadas dá ~8 600 pedidos por dia.

O teste (Worker à parte, `ws-probe`, `server/ws-probe/`; nada muda na app; já desmontado: os comandos abaixo deixaram de existir):

1. `ws-probe.wattometro.workers.dev`, com um Durable Object (SQLite, hibernação). Aceita `/ws?token=…` ou `/ws/<token>` (segredo `PROBE_TOKEN`). Conta as mensagens por hora e tipo, o pico por minuto e os **nomes** dos campos que mudaram (`switch:0.apower`); os valores lêem-se e deitam-se fora. As contagens da hora vão no anexo do socket e passam ao SQLite uma vez por hora (poucas escritas, seja qual for o ritmo).
2. **Tomada do aquecedor** (`192.168.1.57`, escolhida pelo utilizador: liga-se e desliga-se o aquecedor para provocar mudanças). `pnpm ws-probe setup --host 192.168.1.57` (`--path` para o token no caminho), `device`, `stats`, `switch on|off`, `off`. Variáveis `WS_PROBE_URL`, `WS_PROBE_TOKEN` e `WS_PROBE_ADMIN` no `.env`.
3. Medir 24–48 h: mensagens por dia e pico por minuto com o aquecedor a ciclar, quedas e regressos da ligação, pedidos e GB-s no painel, memória livre na tomada.
4. Ordens pelo canal: tempo até à resposta; o `/v1/ingest` continua igual; o botão da tomada continua a mandar; tempo a voltar depois de faltar a luz.
5. No fim: `wrangler delete -c server/ws-probe/wrangler.toml` e tirar as variáveis do `.env` (feito a 2026-12-14; o `off` não se usou, porque a tomada já estava no canal rápido).

Avança-se se: a autenticação funcionar (no URL ou no caminho); as duas tomadas ficarem abaixo de ~10 % dos pedidos e da duração gratuitos; a ordem chegar em menos de 2 s; a ligação voltar em menos de 1 min; a tomada não ficar sem memória.

Na app, depois: `device_commands` continua a ser a referência e o WebSocket só o caminho rápido (sem ligação, a ordem segue no envio do minuto). Uma ordem cumprida pelo canal tem de ficar marcada como cumprida no servidor, porque não passa pelo `wattometro_cmd` do script: senão voltava no envio seguinte e podia desfazer o botão carregado entretanto. O corte automático continua preso ao minuto do quadro (o corte local continua a fazer falta). O Durable Object fica fino e atrás de uma interface, para em Node ser um servidor WebSocket normal.

Registo:

- ☑ 2026-12-12: `ws-probe` publicado; `Ws.SetConfig` na tomada do aquecedor responde `restart_required: true` e não liga sem reiniciar. Antes: `enable: false`, `ssl_ca: "ca.pem"`. Memória livre 140 KB (mínimo 75,7 KB); script `mem_peak` 18,8 KB de ~25 KB.
- ☑ 2026-12-12: o relé da tomada do aquecedor está com `initial_state: "off"`. Num reinício por software (`Shelly.Reboot`, `pnpm ws-probe reboot`) **o relé ficou como estava** (ligado antes e depois); falta ver numa falha de luz, onde deve ficar desligado.
- ☑ 2026-12-12 12:27 UTC: depois do reinício, o WebSocket ligou-se ao fim de 9,6 s, **com o token no URL** (`?token=…`, aceite pelo firmware 2.2.0). Mensagens ao ligar: um `NotifyFullStatus` (~1,5 KB, com o identificador `shellyplugmg3-…`) e um `NotifyStatus` (`ws.connected`).
- ☑ 2026-12-12: **`Switch.Set` pelo canal funciona sem a password da tomada**: desligar 62 ms, ligar 68 ms (do Worker até à resposta da tomada). Memória livre na tomada sem mudança (140 KB).
- ☑ 2026-12-12, 12:27–18:57 UTC: **~2 mensagens por minuto, com o aquecedor parado ou a 1,4 kW** (~120 por hora, ~280 bytes cada; pico 6 por minuto ao ligar). São `NotifyStatus` com o minuto inteiro (`apower`, `current`, `voltage`, `freq`, `aenergy`, `ret_aenergy`, `counts`); `sys.time` uma vez por hora. Dá ~2 900 mensagens por dia, ~145 pedidos contados (0,15 % dos 100 000 gratuitos).
- ☑ 2026-12-12 18:56 UTC: o `/v1/ingest` continua igual (último minuto do aquecedor no D1 a 1 398 W, como o quadro e a cozinha).
- ☐ 2026-12-12 16:02 UTC: a tomada abriu uma ligação nova sem fechar a anterior (motivo por saber: o `ws-probe` não registava a substituição; passou a registá-la).
- ☑ 2026-12-12 18:58 UTC: publicar código novo no `ws-probe` **não cortou a ligação** (a de 16:02 continuou, com as mensagens a chegar).
- ☑ 2026-12-12 12:27 → 2026-12-13 17:18 UTC (29 h, a tomada sem reiniciar: `uptime` 28,9 h): **2 696 mensagens nas últimas 24 h, 135 pedidos contados** (0,14 % do limite gratuito); ~124 por hora, pico de 9 por minuto (23h–00h, o aquecedor a ciclar). **Seis ligações novas em 29 h**: três depois de um `close 1006` (ligação cortada sem aviso, às 04:26, 09:54 e 12:04 UTC), com a tomada **de volta em 27–29 s**; e três (19:36, 07:49 e 14:52) sem fecho nem substituição registados: o Durable Object já não tinha a ligação anterior (provavelmente reiniciado pela Cloudflare) e perdeu as contagens dessa hora até ali, guardadas no anexo do socket, por isso essas horas aparecem com 16–51 mensagens. Quanto tempo esteve sem ligação nesses três casos não se sabe; pelos outros, deve ser menos de 1 min.
- Conclusão parcial: o custo é desprezável e a tomada volta sozinha; mas cai ~6 vezes por dia, por isso uma ordem pode encontrar o canal em baixo durante ~30 s e o envio do minuto tem de continuar como recurso (como planeado). Nada importante pode viver só no anexo do socket ou na memória do Durable Object.
- ☑ 2026-12-13 19:15 UTC, painel da Cloudflare (24 h): Worker `ws-probe` com 7 invocações (as ligações) e 1 ms de CPU; o Durable Object com 3 078 pedidos (as mensagens, antes da conta de 20 para 1: ~154 contados), 6 erros (as 6 quedas, 0,2 %), 0,47 ms de tempo médio por pedido (P99 2,3 ms) e 1,57 MB de memória. Com a hibernação só se paga o tempo ativo: ~3 078 × 0,47 ms × 128 MB ≈ 0,2 GB-s por dia, dos 13 000 gratuitos.
- ☑ 2026-12-13 19:18 UTC, falha de luz (o utilizador tirou e voltou a pôr a tomada do aquecedor): arrancou às 19:18:49 e o WebSocket voltou **6 s depois** (19:18:55), substituindo a ligação antiga, que o Durable Object ainda tinha por aberta (registada como `replaced`, e logo a seguir o `close 1006`). **O relé ficou desligado** (`output: false`, `source: "init"`), como manda o `initial_state: "off"`: depois de uma falta de luz o aquecedor fica desligado até alguém o ligar.
- ☑ 2026-12-13 19:21 UTC, botão da tomada (carregado pelo utilizador para voltar a ligar o aquecedor): o relé ligou (`output: true`, `source: "button"`) e o canal recebeu logo a mudança (`switch:0.output` e `switch:0.source` num `NotifyStatus`). O servidor pode saber de imediato que alguém mexeu à mão na tomada.
- Conclusão do teste: todos os critérios cumpridos (autenticação no URL, ~0,15 % dos pedidos e duração desprezável, ordem em ~65 ms, volta em 6–30 s, memória da tomada estável, botão visto). Falta decidir se se passa à versão a sério (Fase 4).

### Aparelho da tomada

Desde 2026-12-09 (pedido pelo utilizador), opcional: em Definições › Dados e Shelly › Dispositivos, cada tomada ou circuito pode dizer que aparelho tem ligado (um ou mais nomes de aparelhos: os dois níveis do aquecedor, "Aquecedor 1R" e "Aquecedor 2R"). Sem nada marcado, a tomada serve vários aparelhos (a da cozinha) e nunca há avisos. Guardado em `devices.appliance_labels` (migração 0037).

- **Nomes dos ciclos:** numa tomada associada, os ciclos que ela viu começar tomam o nome desses aparelhos (`withPlugged` sobre `plugOwners`, `src/nilm/plug-check.ts`); sem associação, a app deduz o aparelho da tomada pelo que ela viu na maioria das vezes. Um nome associado a uma tomada é **só dessa tomada** (`assignedPlugs`, desde 2026-12-12): um ciclo perde-o quando outra tomada o viu começar, ou quando a tomada dele podia julgar e esteve parada, e fica com outro aparelho que bata certo ou sem nome. Caso real de 12/12: a tostadeira na tomada da cozinha (1,60 kW), que a app não conhecia, aparecia como "Aquecedor 2R" (associado à QuartoPB) com "✓ Confirmado pela tomada Cozinha"; agora fica sem nome até o utilizador lho dar.
- **Outro aparelho:** o Cron (a cada 5 min, `server/src/plug-appliance.ts`) lê os últimos 20 minutos da tomada. Um uso é uma sequência de minutos a 30 W ou mais (pausas do termóstato até 3 min dentro), de pelo menos 3 minutos; muda de uso quando o pico sai do patamar. A potência do uso é a mediana dos picos dos minutos, que numa carga resistiva a ciclar é a potência ligada. Se o último uso não bate com nenhum dos aparelhos (margem de 15 % ou 25 W: a tomada mede à sua tensão, o aparelho foi aprendido a 230 V pelo quadro), fica marcado no dispositivo (`other_since`, `other_w`) e avisa uma vez: em Agora, junto à tomada ("Sim, mudei" abre os Dispositivos; "Não, ignorar" esquece-o até ao uso seguinte), e por notificação push a quem ativou "Uma tomada parece ter outro aparelho ligado" (`docs/alerts.md`). Desaparece quando o aparelho volta, ao dispensar, ou ao mudar a associação (`src/domain/plug-appliance.ts`).
- Custo: 20 linhas lidas por tomada associada a cada 5 min (~5 800 por dia).

### O que está ligado

Desde 2026-12-12 (pedido pelo utilizador; passo 1 de 3). Numa tomada para vários aparelhos (sem «Aparelho da tomada»), em Agora › Tomadas e circuitos:

- **«O que está ligado?»**: um nome, novo ou já conhecido (os aparelhos que a app reconhece e o que já foi dito), dado ao uso que está a decorrer ou, sem nenhum, ao seguinte (`PUT /v1/devices/:id/plugged`). **Acaba com esse uso** (desde 2026-12-16, pedido pelo utilizador: na tomada da cozinha, o «Airfryer Philips» dito a 15/12 dava nome à batedeira no dia seguinte). Sem uso nas 12 h seguintes, esquece-se. O servidor guarda-o aberto; o fim calcula-se no browser a partir dos usos da tomada (`closePlugged`, `src/domain/plug-labels.ts`; `closeByTraces`, `src/nilm/plug-check.ts`), também para os nomes antigos. «Nada ou vários» continua a acabá-lo logo. Nos dois formulários (este e «O que era?»), desde 2026-12-16 (pedido pelo utilizador), uma lista com os nomes de «Os teus equipamentos» (`docs/equipment.md`) para escolher um, ou escreve-se um nome novo; ao escrever, a app sugere também os aparelhos que reconhece e o que já foi dito.
- **Usos de hoje**: cada uso da tomada (segundos a 30 W ou mais, pelo menos 1 min: `plugUses`) com a hora, a duração e a potência mediana. Um uso acaba quando a tomada fica **mais de 1 minuto** abaixo de 30 W (eram 3 min até 2026-12-16); a ventoinha da airfryer (~18 W) entre os pulsos do termóstato (~30 s) não o parte. Acaba também quando a tomada deixa de gastar (abaixo de 5 W) e volta com uma potência mais de 3 vezes maior ou menor durante pelo menos 10 s: um aparelho trocado por outro (só com valores ao segundo). O nome é o do uso, se lhe foi dado, ou o que se disse ligado durante ele, o último dito (`labelOfUse`). Sem nome: **«O que era?»** (`POST /v1/devices/:id/uses`), que substitui um nome dado a um uso sobreposto.
- **O nome dito entra nos equipamentos** (desde 2026-12-17, pedido pelo utilizador): um nome dito numa tomada («O que está ligado?» ou «O que era?») que ainda não está em «Os teus equipamentos» é lá acrescentado, só com o nome (`ensureEquipment`, `server/src/repo/equipment.ts`); com a lista cheia, fica de fora.
- **Um pedaço do aparelho não o ensina** (desde 2026-12-17): um ciclo da casa que a tomada viu começar com menos de metade do pico do uso em que estava (`LESSON_SHARE`, `src/nilm/plug-lessons.ts`; `plugUsePeaks`, `src/nilm/plug-check.ts`) não ensina o quadro: é a luz, a eletrónica ou o termóstato apanhado a meio, não o aparelho. Fica com o nome do aparelho (o de potência mais próxima) e conta no dia dele. A 16/12, um ciclo de 37 W visto com a Pizza Maker (1 200 W) na cozinha virou uma «Pizza Maker» de 37 W, que depois dava esse nome a 12 pequenos consumos da noite (apagada à mão no D1). Desde 17/12 também não ensina um ciclo abaixo de 50 W nem um que a tomada não viu como uso (um pico de poucos segundos): um pico de 6 s e 30 W na cozinha, com a Pizza Maker dita ligada, voltou a criar uma «Pizza Maker» de 30 W (também apagada). Um pedaço com o nome de um aparelho maior fica no cartão «Pequenos consumos (até 50 W)», com o nome na linha, e não num cartão próprio (`isOwnPower`, `src/nilm/small.ts`). Desde 17/12 uma tomada só confirma um ciclo se subir pelo menos metade da potência dele (`risesBy`): com a tolerância de 30 W do detetor, a cozinha a subir 0–5 W «confirmava» os 33 W da casa como a Pizza Maker. E um nome dito numa só tomada é dessa tomada, como o dado em Definições: um ciclo que ela podia julgar e em que ficou parada perde-o (`saidPlugs`).
- **A tomada reconhece o que já conhece** (desde 2026-12-16, `src/nilm/plug-recognise.ts`): cada uso nomeado pelo utilizador, por «O que era?» ou pelo que disse ligado, fica guardado com o aspeto que teve na tomada (`signatureOfUse`: a potência mediana, o percentil 90 e, com pulsos regulares, o ritmo; migração 0042, `power_w`, `peak_w`, `period_s`). Um uso nomeado pelo que se disse ligado é guardado assim pela página Agora, depois de acabar. Um uso sem nome que se pareça (potência ±20 %, percentil 90 ±25 %, ritmo ±30 % quando os dois o têm) com um dos últimos 300 nomeados nessa tomada (`GET /v1/plug-uses/known`) aparece com esse nome e «(reconhecido)», e «pode ser também…» quando outros nomes também servem. Um uso que não se pareça com nenhum fica com «O que era?»; a decorrer, Agora diz «A gastar … com um aparelho que ainda não conheço» e pergunta «O que está ligado?». Um nome reconhecido não se guarda nem ensina o quadro (passo 2): só o que o utilizador disse. Na cozinha, de 9 a 16/12: airfryer 2012 W com pulsos a cada 53 s, Airfryer Philips ~1,35–1,39 kW, tostadeira ~1,51 kW, batedeira 121–142 W; a Philips e a tostadeira ficam perto uma da outra (dúvida mostrada).
- Guardado em `plug_labels` (migração 0038): `kind` `plugged` (de `start` até `end`, `null` enquanto estiver ligado) ou `use` (um uso nomeado depois). Nomes livres, até 60 caracteres. Entra na cópia da casa (`docs/backup.md`).
- Visto num servidor local (2026-12-12): uma tomada com dois usos (3 min a 1,60 kW e 2 min a 142 W), nomeados pelos dois caminhos, no computador e no telemóvel.
- **Passo 2, a tomada ensina o aparelho** (`src/nilm/plug-lessons.ts`): um ciclo do quadro que a tomada viu começar enquanto se disse que X estava nela é X (`nameByPlugLabels`, por cima dos nomes deduzidos), seja qual for a duração; enquanto nenhum aparelho X lhe servir, fica sem nome (nunca o de outro de potência parecida). E a app aprende X a partir desse ciclo, como se o utilizador lhe tivesse dado o nome (`plugLessons` → `addAppliance`: um aparelho novo, ou as durações alargadas de um com o mesmo nome e forma), um ciclo por nome de cada vez, na página do dia e nos últimos 30 dias (`src/app/plug-learning.ts`). A assinatura é a do quadro, não a da tomada: a classificação compara ciclos do quadro, e a tomada mediu 1,60 kW onde o quadro viu 1,50 kW (fora da margem de 5 %). Um aparelho que o quadro não separa (a batedeira, ~140 W a variar) não ganha assinatura: fica só nos usos da tomada.
- **Passo 3:** cada uso da tomada mostra o custo (a energia dela por quarto de hora, `quartersOfUse`, com o tarifário e o dia da casa, `applianceCostCents`); e um ciclo que nenhuma tomada confirmou e que serve também a outro aparelho de outro nome diz «pode ser também…» (`alsoFits`, `src/nilm/appliances.ts`): a tostadeira e o micro-ondas, ~1,5 kW e 1–2 min, não se distinguem pelo quadro.

### Ligação até à tomada

Quando um aparelho numa tomada puxa uma corrente I, a tensão na tomada desce I × (a resistência da rede + a dos fios do quadro até à tomada); o Shelly do quadro só vê a primeira parte. A tensão da tomada menos a do quadro, com a tomada a gastar e parada, difere por isso de I × a resistência da ligação até à tomada (os dois condutores, a tomada, a ficha e o que estiver pelo meio); as variações da rede veem-se nos dois e cancelam-se (`src/domain/plug-wiring.ts`).

- Medido de 11 a 13/12/2026 com os minutos do D1: parada, a tomada do aquecedor mede sempre 2,1–2,2 V acima do quadro (a diferença de calibração; ±0,1 V); com o aquecedor (6,3 A) fica 1,2 V abaixo. Dá **0,54 Ω, igual em todos os usos (±0,02 Ω)**. A cozinha, com a tostadeira (6,8 A): ~0,58 Ω.
- Basta o minuto (`voltage_avg_dv` dos dois, pelo mesmo minuto), sem os valores ao segundo: o aquecedor não os envia.
- Conta só os minutos da tomada com 300 W ou mais sem variar (máx. − mín. ≤ 5 %) e compara-os com os minutos parados (< 30 W) do mesmo dia; um dia conta com 30 minutos parados e algum minuto a gastar, e a semana com 3.
- O Cron soma, uma vez por dia de Lisboa e 6 h depois de acabar (os minutos atrasados), os minutos de cada tomada contra os do quadro (`plug_wiring`, migração 0040; ~3 000 linhas lidas por dia com duas tomadas). Na primeira vez faz os últimos 37 dias. Não vai na cópia da casa: refaz-se a partir dos minutos.
- Qualidade › «Ligação até às tomadas»: a resistência dos últimos 7 dias, quanto a tensão desce a mais com a corrente medida, a dos 30 dias antes e cada dia. Avisa quando a dos últimos 7 dias passa a habitual em 20 % e pelo menos 0,1 Ω (critério da app, não um limite regulamentar).

### Papel de cada dispositivo

Cada dispositivo diz o que mede (`devices.role`, migração 0035; `src/domain/device-role.ts`): a casa inteira (`house`, o EM do quadro), um circuito (`circuit`) ou uma tomada (`appliance`). Só a casa inteira entra no consumo da casa, na potência contratada, na qualidade da tensão, nos avisos e no NILM; os circuitos e as tomadas aparecem à parte (Agora; Consumo, ao escolher o contador). O servidor filtra nas rotas (`/v1/power`, `/v1/quality`, `/v1/outages`, avisos), lendo as linhas das tomadas e deitando-as fora: são poucas, e assim nenhuma consulta SQL mudou. Um dispositivo que já não está na lista conta como a casa (os dados de antes dos papéis eram dela).

## Por confirmar com o aparelho (lista para a Fase 1.1)

- [x] Modelo e firmware
- [x] Resposta real de `EM1.GetStatus`, `EM1Data.GetStatus`, `Sys.GetStatus` → `fixtures/private/`, e equivalentes sintéticas em `fixtures/shelly/`
- [x] Ritmo de atualização dos valores ao segundo
- [x] Natureza (média vs instantâneo) dos valores ao segundo: média de ~1 s (2026-10-25)
- [x] HTTPS para `app.wattometro.workers.dev` com o `ca.pem` incluído
- [x] Memória do script com a fila cheia; tamanho real do pedido por minuto
