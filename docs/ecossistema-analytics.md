# Ecossistema Completo de Analytics

> O que foi construído vai muito além de um pixel. Este documento descreve todas as camadas do sistema.

---

## Visão Geral

```
┌──────────────────────────────────────────────────────────────────────────┐
│                        SITE DO CLIENTE                                    │
│                                                                           │
│   <script src="analytics.seudominio.com/t.js" data-site="meu-site">      │
│   <script src="analytics.seudominio.com/af.js">  (anti-flicker A/B)      │
└────────────────────────────────┬─────────────────────────────────────────┘
                                 │ eventos, sessões, A/B variants
                                 ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                  ANALYTICS WORKER (Cloudflare Worker + D1)               │
│                                                                           │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────┐  ┌───────────────┐ │
│  │  t.js Pixel  │  │  A/B Testing │  │  Funis        │  │  Discovery    │ │
│  │  (tracking)  │  │  (Bayesian)  │  │  (análise)    │  │  (auto)       │ │
│  └─────────────┘  └──────────────┘  └──────────────┘  └───────────────┘ │
│                                                                           │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────┐  ┌───────────────┐ │
│  │  SmartForms  │  │  UTM Manager │  │  OTA Leakage  │  │  Cloudbeds    │ │
│  │  (lead cap)  │  │  (short lnk) │  │  (perda OTAs) │  │  Webhooks     │ │
│  └─────────────┘  └──────────────┘  └──────────────┘  └───────────────┘ │
└────────────────────────────────┬─────────────────────────────────────────┘
                                 │
               ┌─────────────────┼───────────────────────┐
               │                 │                         │
               ▼                 ▼                         ▼
      ┌──────────────┐  ┌──────────────┐         ┌──────────────┐
      │   D1 (SQLite) │  │  CAPI Gateway│         │   Dashboard   │
      │   (dados)     │  │  (Meta+GAds) │         │   (Next.js)   │
      └──────────────┘  └──────────────┘         └──────────────┘
```

---

## Camada 1: O Pixel (t.js)

**O que faz:** Coleta dados de comportamento dos visitantes — pageviews, sessões, UTMs, device, país, fingerprint.

**Como instalar:**
```html
<!-- Via GTM ou diretamente no <head> -->
<script>
(function(){
  var s = document.createElement('script');
  s.src = 'https://analytics.seudominio.com/t.js';
  s.setAttribute('data-site', 'meu-site');  // identificador único do site
  s.defer = true;
  document.head.appendChild(s);
})();
</script>
```

**O que o pixel rastreia automaticamente:**
- `pageview` — cada página visitada
- `session_start` — início de nova sessão (30min de inatividade = nova sessão)
- `click_outbound` — cliques em links externos
- `form_submit` — envios de formulários
- `scroll_depth` — profundidade de scroll (25%, 50%, 75%, 90%)
- UTMs preservados durante toda a sessão
- Fingerprint anônimo do visitante (cross-session, sem cookies third-party)

**Eventos customizados:**
```javascript
// Disparar evento customizado pelo t.js instalado
window._fnTrack?.('button_click', { button: 'cta-hero', page: 'home' });

// Identificar usuário (liga email ao visitor_id)
window._fnIdentify?.({ email: 'user@example.com', session_id: window._fnSessionId });
```

---

## Camada 2: Anti-flicker (af.js)

**O que faz:** Esconde o `<body>` enquanto o A/B test carrega, evitando que o visitante veja a versão original antes da variante aplicada.

**Como instalar:** ANTES do GTM e SÍNCRONO (sem defer/async):
```html
<head>
  <!-- 1. Anti-flicker PRIMEIRO (síncrono, sem defer) -->
  <script src="https://analytics.seudominio.com/af.js"></script>

  <!-- 2. GTM depois -->
  <script>(function(w,d,...){...})(window,document,'GTM-XXXXXX')</script>
</head>
```

**Como funciona internamente:**
1. O `af.js` busca do Worker a lista de paths com A/B tests ativos
2. Se a página atual está sendo testada, aplica `body { opacity: 0 }` instantaneamente
3. O pixel (`t.js`) remove o anti-flicker após aplicar a mutação da variante
4. Safety timeout de 3 segundos — nunca deixa a página invisível para sempre

---

## Camada 3: A/B Testing (Bayesian)

**O que é:** Sistema completo de A/B testing com estatística Bayesiana — sem precisar de ferramentas como VWO, Optimizely ou Google Optimize (descontinuado).

### Criar um teste

```bash
# Via API (autenticado)
curl -X POST https://analytics.seudominio.com/api/tests \
  -H "Authorization: Basic BASE64_USER_PASS" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Hero CTA Test",
    "target_url": "https://seusite.com/",
    "variants": [
      { "name": "controle", "weight": 0.5, "code": "" },
      { "name": "variante_a", "weight": 0.5, "code": "document.querySelector(\".hero-cta\").textContent = \"Reserve Agora\"" }
    ]
  }'
```

### Atribuição de variante (no site)

```javascript
// O pixel faz isso automaticamente, mas você pode chamar diretamente
const response = await fetch(`https://analytics.seudominio.com/variant?test_id=123&visitor_id=${visitorId}`);
const { variant, code } = await response.json();

// Aplicar mutação
if (code) eval(code);
```

### Goals e conversões

```bash
# Definir goal do teste (ex: clique no botão de reserva)
curl -X POST https://analytics.seudominio.com/api/tests/123/goals \
  -H "Authorization: Basic BASE64" \
  -d '{
    "goals": [
      { "event_type": "click", "event_name": "cta_reservar", "name": "Clique CTA" },
      { "event_type": "pageview", "page_path": "/obrigado", "name": "Página de Obrigado" }
    ]
  }'
```

### Resultados (Bayesian)

```bash
# Ver resultados com probabilidade de ganho
curl "https://analytics.seudominio.com/api/tests/123/results" \
  -H "Authorization: Basic BASE64"

# Resposta:
{
  "test_id": 123,
  "status": "running",
  "variants": [
    { "name": "controle", "visitors": 1234, "conversions": 45, "rate": 0.0365 },
    { "name": "variante_a", "visitors": 1198, "conversions": 67, "rate": 0.0559,
      "probability_to_beat_control": 0.94, "uplift": "+53%" }
  ],
  "winner": "variante_a",
  "confidence": "94%"
}
```

### Tipos de teste suportados

| Tipo | O que testa | Exemplo |
|------|------------|---------|
| **A/B simples** | 2 variantes | Botão vermelho vs azul |
| **MVT (Multivariado)** | Combinações de elementos | Headline × CTA × imagem |
| **Funnel Branches (DAG)** | Diferentes caminhos de funil | LP1→Form vs LP2→Chat |
| **Observacional** | Analisa comportamento sem mudar nada | Qual sequência de páginas converte mais |

---

## Camada 4: Funis

**O que é:** Análise de taxa de conversão em sequências de páginas ou eventos.

### Criar funil

```bash
curl -X POST https://analytics.seudominio.com/api/funnels \
  -H "Authorization: Basic BASE64" \
  -d '{
    "name": "Funil de Reserva",
    "steps": [
      { "label": "Home", "event_type": "pageview", "page_path": "/" },
      { "label": "Página do Quarto", "event_type": "pageview", "page_path": "/quartos/*" },
      { "label": "Clicou Reservar", "event_type": "click", "event_name": "btn_reservar" },
      { "label": "Cloudbeds (Reserva)", "event_type": "pageview", "page_path": "*.cloudbeds.com/*" }
    ]
  }'
```

### Ver métricas

```bash
curl "https://analytics.seudominio.com/api/funnels/1/metrics?days=30"

# Resposta:
{
  "steps": [
    { "label": "Home", "visitors": 10000, "rate": "100%" },
    { "label": "Página do Quarto", "visitors": 3200, "rate": "32%" },
    { "label": "Clicou Reservar", "visitors": 890, "rate": "8.9%" },
    { "label": "Cloudbeds (Reserva)", "visitors": 234, "rate": "2.34%" }
  ],
  "overall_conversion": "2.34%"
}
```

---

## Camada 5: Discovery Automático

**O que é:** O sistema analisa os dados de comportamento e sugere/descobre funis automaticamente, sem precisar configurar nada.

### Endpoints principais

```bash
# Funil de conversão detectado automaticamente
GET /api/discovery/funnel?site_id=meu-site&days=30

# Mapa de fluxo de navegação (grafo de páginas)
GET /api/discovery/flow-map?site_id=meu-site

# Jornadas multi-sessão (grafo user-centric)
GET /api/discovery/journeys?site_id=meu-site

# Canais de reserva (direto vs OTAs)
GET /api/discovery/booking-channels?days=30

# Pontos de saída (onde os usuários abandonam)
GET /api/discovery/exit-points?site_id=meu-site

# URLs mais visitadas (para autocomplete no builder de funis)
GET /api/discovery/top-items?site_id=meu-site&q=quartos
```

---

## Camada 6: OTA Leakage

**O que é:** Detecta visitantes que vieram ao site direto (ou via anúncio), mas acabaram reservando via OTA (Booking, Airbnb, etc.) — vazamento de receita.

**Dois tipos de leakage detectados:**

| Tipo | Cenário | Impacto |
|------|---------|---------|
| **Tipo 1** | Visitante viu "Booking.com" no mapa de fluxo | Reserva que deveria ter sido direta |
| **Tipo 2** | Visitante saiu do site → OTA → voltou depois com reserva Cloudbeds | Atribuição incorreta (OTA pegou o crédito) |

```bash
# Relatório de leakage
GET /api/ota-leakage?days=30&site_id=meu-site
```

---

## Camada 7: SmartForms

**O que é:** Formulários embed que capturam leads diretamente do site, com lógica condicional (tipo Typeform, mas hospedado por você).

**Como usar no site:**
```html
<!-- Script do SmartForm -->
<script src="https://analytics.seudominio.com/smartform.js"></script>

<!-- Embed do formulário -->
<div data-smartform="ID_DO_FORMULARIO"></div>
```

**Integração com CRM:**
O SmartForm envia o lead direto para o GHL (GoHighLevel) via webhook configurado no formulário.

---

## Camada 8: UTM Manager e Short Links

**UTM Manager:** Interface para criar e gerenciar links UTM rastreáveis.

```bash
# Criar UTM link
POST /api/utm-links
{
  "destination": "https://seusite.com/quartos",
  "utm_source": "meta-ads",
  "utm_medium": "cpc",
  "utm_campaign": "carnaval-2026"
}
# Retorna: https://seusite.com/quartos?utm_source=meta-ads&utm_medium=cpc&utm_campaign=carnaval-2026
```

**Short Links:** Encurtadores próprios que preservam UTMs.

```bash
POST /api/short-links
{ "url": "https://link-longo.com/...", "slug": "carnaval" }
# Retorna: https://analytics.seudominio.com/go/carnaval
```

---

## Camada 9: Cloudbeds Webhooks

**O que é:** Recebe eventos de reserva em tempo real do Cloudbeds (sistema de gestão hoteleira) e armazena no banco de dados para análise.

**Eventos capturados:**
- `reservation.created` — reserva criada
- `reservation.status_changed` — check-in, check-out, cancelamento
- `accounting.transaction` — transação financeira

**Como configurar:**

1. No painel Cloudbeds: Settings > Webhooks
2. URL: `https://analytics.seudominio.com/webhook/cloudbeds?secret=SEU_SECRET`
3. Selecionar os 3 eventos acima
4. Repetir para cada property

**O webhook alimenta:**
- Funil de conversão (reservas como último passo)
- OTA Leakage detection
- Dashboard de receita
- Relatórios automáticos

---

## Integração com CAPI Gateway

Quando uma reserva chega via webhook Cloudbeds, o sistema automaticamente:

1. Verifica se há uma sessão de visitante associada ao email
2. Recupera o `gclid` e `fbc` armazenados (via `/store` do CAPI Gateway)
3. Dispara evento `Purchase` para Meta CAPI e Google Ads

Esse é o ciclo completo: **anúncio → site → reserva → conversão rastreada server-side**.

---

## Stack Técnica

| Componente | Tecnologia |
|-----------|-----------|
| Analytics Worker | Cloudflare Workers (ES Modules) |
| Banco de dados | Cloudflare D1 (SQLite) |
| Pixel (t.js) | JavaScript puro (<10KB) |
| Dashboard | Next.js + Tailwind |
| CAPI Gateway | Cloudflare Workers separado |
| Offline storage | Cloudflare KV |
| Assets | Cloudflare R2 |
| PMS | Cloudbeds (webhooks) |
| CRM | GoHighLevel (GHL) |

---

## Por que não usar ferramentas prontas?

| Ferramenta pronta | Problema | Nossa solução |
|------------------|---------|---------------|
| Google Analytics 4 | Dados não são seus, bloqueado por ad blockers | D1 + pixel próprio |
| Google Optimize | Descontinuado em 2023 | A/B testing próprio (Bayesian) |
| Mixpanel/Amplitude | $500+/mês, dados em servidor externo | D1 próprio, custo quase zero |
| Server GTM | Requer instância $50+/mês | Cloudflare Workers (incluso no plano) |
| VWO/Optimizely | $1000+/mês | A/B testing próprio |
| Hotjar | Dados externos, LGPD complicado | Dados no seu D1 |

**Custo total desta stack:** ~$20/mês (Cloudflare Workers Paid Plan).
