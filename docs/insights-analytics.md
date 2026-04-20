# Insights — Tudo que aprendi construindo este sistema

> Lições reais de um sistema rodando em produção para um hotel com 5 propriedades, BR + AR.

---

## 1. O pixel próprio é mais valioso do que parece

Quando você usa o GA4, os dados são do Google. Quando você usa o Mixpanel, os dados são deles.

**Com o pixel próprio + D1, os dados são seus para sempre.**

Isso significa que você pode:
- Consultar qualquer coisa com SQL puro
- Cruzar dados de booking (Cloudbeds) com dados de comportamento (pixel)
- Construir modelos preditivos sem depender de exportações

**Na prática:** descobrimos que visitantes que acessam a página de quartos 3+ vezes na mesma sessão convertem 4x mais. Isso virou uma regra de remarketing personalizado que o GA4 nunca teria permitido.

---

## 2. Server-side tracking não é opcional — é a nova linha de base

**Ad blockers bloqueiam o pixel do browser em ~30% dos usuários.**

Com CAPI server-side, esses eventos chegam de qualquer forma. A Meta usa os dados para otimizar os anúncios, e você atribui conversões que antes eram "perdidas".

**Resultado medido:** +25-35% de conversões rastreadas após implementar CAPI.

---

## 3. Event Match Quality (EMQ) é a métrica que mais importa no Meta

EMQ determina se a Meta consegue associar seu evento a um perfil. Quanto maior, melhor a otimização dos anúncios.

**O que descobrimos que mais impacta o EMQ:**

1. `fbc` (click ID do Facebook) — mais importante de todos. Só aparece quando o usuário veio de um anúncio. Salvar no cookie `_fbc` e enviar SEMPRE.
2. `email` — segundo mais importante. Capturar em qualquer formulário do site.
3. `fbp` — o pixel do browser gera automaticamente. Passar para o server.

**EMQ de 9/10 vs 5/10** faz diferença real no custo por conversão. Já vimos queda de 40% no CPL depois de melhorar o EMQ.

---

## 4. Conversões offline são onde está o dinheiro real (para hotéis)

Muitos leads entram pelo site, mas fecham via WhatsApp ou telefone dias depois. Sem conversão offline, esses aparecem como "não atribuídos".

**O fluxo que implementamos:**

1. Visitante preenche formulário → `/store` salva `email + gclid + fbc` no KV (30 dias)
2. 3 dias depois, recepcionista confirma reserva no CRM
3. CRM chama `/offline/{cliente}` com o email
4. O gateway recupera o gclid do KV e dispara conversão para Google Ads e Meta

**Resultado:** atribuímos ~30% mais conversões que antes eram "perdidas".

---

## 5. O anti-flicker é crítico para A/B testing

Sem o `af.js`, o visitante vê a versão original por uma fração de segundo antes da variante ser aplicada. Isso chama "flicker" e afeta os resultados do teste.

**A ordem de carregamento importa:**
```html
<head>
  <!-- PRIMEIRO: af.js, síncrono, sem defer -->
  <script src="analytics.seudominio.com/af.js"></script>

  <!-- DEPOIS: GTM -->
  <script>/* GTM snippet */</script>
</head>
```

Se você inverter, o flicker volta.

**O safety timeout de 3 segundos** é crucial: se o pixel demorar a carregar (conexão lenta), o body volta ao normal em 3 segundos para não travar a página.

---

## 6. Estatística Bayesiana é melhor que frequentista para testes com pouco tráfego

O método frequentista tradicional (p-value, 95% de confiança) exige muita amostra. Para sites com 5.000-10.000 visitantes/mês, os testes demoram meses.

**O método Bayesiano calcula "probabilidade de ser o vencedor"** — muito mais intuitivo e útil com amostras menores.

```
Variante A: 45 conversões em 1.234 visitantes (3.6%)
Variante B: 67 conversões em 1.198 visitantes (5.6%)
Probabilidade de B ser melhor: 94%
Uplift estimado: +53%
```

Na prática: 94% é suficiente para tomar decisão. Não precisa esperar 99%.

---

## 7. OTA Leakage foi a maior surpresa

Construímos o detector de OTA leakage esperando encontrar 10-15% de vazamento. Encontramos **28%** das reservas indo para OTAs mesmo quando o visitante havia chegado pelo site direto (ou anúncio pago).

**Por que acontece:**
- Visitante chega ao site, gosta, mas não reserva imediatamente
- Vai pesquisar no Booking.com "para comparar" → reserva lá
- O site perdeu a reserva E o Booking ainda cobra comissão

**O que foi possível fazer com essa informação:**
- Identificar quais páginas tinham maior leakage e melhorar a UX
- Criar urgência com ofertas de "preço direto" nas páginas com maior taxa de saída para OTA
- Remarketing específico para visitantes que saíram para concorrentes

---

## 8. multi-site com um único worker foi a decisão certa

Em vez de um worker por site, usamos o campo `data-site` para identificar de onde vem o evento.

**Vantagem:** um único banco D1 com dados de todos os sites. Análise cross-site é trivial.

**Cuidado:** os custos de D1 e Workers crescem com volume. Para sites com <100K visitas/mês, o plano Workers Paid ($5/mês) é suficiente. Acima disso, verificar o pricing.

---

## 9. O webhook do Cloudbeds é a "cola" de tudo

O Cloudbeds é o sistema de gestão de reservas. Quando o webhook chega, sabemos:
- Qual reserva foi criada
- Por qual canal (direto, Booking, Airbnb, etc.)
- Para qual property
- Qual o valor

**Cruzando com o banco do pixel**, conseguimos saber:
- Qual campanha trouxe esse hóspede
- Qual página ele visitou antes de reservar
- Quantas sessões teve antes da reserva
- Se veio de um anúncio pago (gclid) ou orgânico

Isso é o que torna o sistema realmente poderoso. Sem o webhook, temos dados de comportamento. Com ele, temos atribuição completa.

---

## 10. Cloudflare D1 (SQLite) é suficiente para análises hoteleiras

A pergunta mais comum: "SQLite aguenta?"

**Resposta:** para 100K-1M eventos/mês, aguenta muito bem. D1 tem cache agressivo e o Cloudflare entrega as queries de edge (próximo ao usuário).

O que não funciona bem no D1:
- Queries com JOINs muito complexos (5+ tabelas)
- Agregações em tabelas com >10M de linhas sem índice
- Window functions avançadas (suporte parcial)

Para esses casos, a solução foi **pré-computar métricas em background** e armazenar em tabelas de summary.

---

## 11. A cadeia completa que ninguém ensina

A maioria dos tutoriais ensina peças isoladas. A cadeia real é:

```
Google Ads / Meta Ads
    ↓ anúncio com gclid/fbclid
Página do site
    ↓ pixel captura, armazena gclid em cookie
    ↓ visitante preenche formulário → /store salva gclid+email no KV
    ↓ visitante NÃO reserva agora
WhatsApp / Recepção (3 dias depois)
    ↓ visitante reserva por telefone
    ↓ CRM chama /offline com o email
CAPI Gateway
    ↓ recupera gclid do KV
    ↓ envia conversão para Google Ads + Meta
Google Ads / Meta
    ↓ otimiza campanhas com o dado de conversão
    ↓ encontra mais pessoas parecidas com quem converteu
```

**Cada elo dessa cadeia que você perder, piora a otimização dos anúncios.**

---

## 12. Normalização de UTMs é subestimada

Sem normalização, você tem:
- `google` e `Google` e `GOOGLE` como sources diferentes
- `cpc` e `paid` e `ppc` como o mesmo canal
- `instagram` e `ig` e `insta` para a mesma rede

**Criamos um mapa de normalização** que unifica essas variantes antes de armazenar. Resultado: dashboards com dados limpos e comparações corretas.

```javascript
const SOURCE_NORM = {
  'adwords': 'google-ads',
  'googleads': 'google-ads',
  'ig': 'instagram-organic',
  'fb': 'meta-ads',
  'meta': 'meta-ads',
};
```

---

## 13. Privacy-first não é oposto de dados ricos

Todos os PII (email, phone, nome) são hasheados SHA-256 antes de armazenar ou enviar para Meta/Google.

**Você continua conseguindo:**
- Cruzar visitas da mesma pessoa (pelo hash — sem saber quem é)
- Enviar conversões para Meta/Google com qualidade (eles fazem o dehash no lado deles)
- Responder a solicitações de exclusão de dados (deletar pelo hash)

**Sem infringir LGPD/GDPR** — porque você nunca armazena o dado em plaintext.
