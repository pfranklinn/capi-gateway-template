# CAPI Gateway — Cloudflare Worker de Tracking

> Servidor de conversões server-side para Meta CAPI + Google Ads Enhanced Conversions.
> Deploy em Cloudflare Workers em menos de 30 minutos.

---

## O que é isso?

Um **Cloudflare Worker** que funciona como gateway server-side para:

- **Meta Conversions API (CAPI)** — substitui/complementa o pixel do browser
- **Google Ads Enhanced Conversions** — melhora atribuição de conversões
- **Conversões offline** — rastreia vendas que acontecem depois (WhatsApp, telefone)

### Por que server-side?

| Problema | Solução |
|---------|---------|
| Ad blockers bloqueiam o pixel | Server-side passa direto |
| iOS 14+ limita tracking no browser | CAPI não depende de cookies |
| Cookies third-party estão acabando | First-party data via CAPI |
| Conversões offline sem rastreamento | KV Storage armazena o click ID |

---

## Arquitetura

```
Site do Cliente
    │
    ├── Browser: Meta Pixel (fbq) + captura fbc/fbp/gclid
    │
    └── Servidor: POST → capi.seudominio.com
                          │
                    ┌─────▼──────────────────────────┐
                    │    CAPI Gateway (CF Worker)     │
                    │  - Multi-tenant (N clientes)    │
                    │  - Hash automático (SHA-256)    │
                    │  - KV para conversões offline   │
                    └─────┬──────────────┬────────────┘
                          │              │
                    ┌─────▼──────┐ ┌─────▼──────────┐
                    │ Meta CAPI  │ │ Google Ads API  │
                    │  v21.0     │ │  v18 (upload   │
                    └────────────┘ │  click conv.)  │
                                   └────────────────┘
```

---

## Funcionalidades

- **Multi-tenant**: suporte a N clientes no mesmo Worker (credenciais separadas)
- **Hash automático**: SHA-256 aplicado em email, phone, nome antes de enviar
- **Deduplicação**: `event_id` previne eventos duplicados (browser + server)
- **Conversões offline**: armazena gclid/fbc via `/store`, recupera no `/offline`
- **EMQ Tips**: a resposta inclui dicas de qualidade do match (Event Match Quality)
- **CORS**: pronto para chamadas do browser

---

## Pré-requisitos

| Ferramenta | Versão |
|-----------|--------|
| Node.js | >= 16 |
| Wrangler CLI | >= 3.0 |
| Conta Cloudflare | Gratuita funciona |
| Conta Meta Business | Para CAPI |
| Conta Google Ads | Para Enhanced Conversions |

---

## Instalação

### 1. Clonar e instalar

```bash
git clone https://github.com/pfranklinn/capi-gateway-template.git
cd capi-gateway-template
npm install
```

### 2. Configurar wrangler.toml

```bash
cp wrangler.toml.example wrangler.toml
```

Editar `wrangler.toml`:
- Substituir `SEU_ACCOUNT_ID` pelo seu Cloudflare Account ID
- Ajustar o nome do worker se quiser
- Configurar o KV namespace (criado no próximo passo)

### 3. Criar KV Namespace (conversões offline)

```bash
npx wrangler kv:namespace create "CLICK_IDS"
# Copie o id retornado e cole no wrangler.toml em kv_namespaces
```

### 4. Configurar Secrets

```bash
# Meta CAPI
npx wrangler secret put META_PIXEL_ID
npx wrangler secret put META_ACCESS_TOKEN

# Se tiver múltiplos clientes:
npx wrangler secret put META_PIXEL_ID_CLIENTE1
npx wrangler secret put META_ACCESS_TOKEN_CLIENTE1

# Google Ads (opcional)
npx wrangler secret put GOOGLE_ADS_CUSTOMER_ID
npx wrangler secret put GOOGLE_ADS_CONVERSION_ACTION_ID
npx wrangler secret put GOOGLE_ADS_DEVELOPER_TOKEN
npx wrangler secret put GOOGLE_ADS_ACCESS_TOKEN
```

### 5. Deploy

```bash
npx wrangler deploy
# Output: https://capi-gateway.SEU_SUBDOMINIO.workers.dev
```

### 6. Configurar domínio próprio (opcional)

No Cloudflare Dashboard:
- Workers & Pages → capi-gateway → Triggers → Custom Domains
- Adicionar: `capi.seudominio.com`

---

## Uso

### Evento simples (PageView)

```javascript
fetch('https://capi.seudominio.com', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    event_name: 'PageView',
    email: 'user@example.com',
    url: window.location.href
  })
});
```

### Evento com multi-tenant

```javascript
// POST para /cliente1 usa credenciais META_PIXEL_ID_CLIENTE1
fetch('https://capi.seudominio.com/cliente1', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    event_name: 'Purchase',
    email: 'user@example.com',
    fbc: getCookie('_fbc'),
    fbp: getCookie('_fbp'),
    gclid: getCookie('_gclid'),
    value: 250.00,
    currency: 'BRL'
  })
});
```

### Conversão offline (2 etapas)

```javascript
// Etapa 1: Armazenar click IDs quando usuário preenche formulário
fetch('https://capi.seudominio.com/store', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'user@example.com',
    fbc: getCookie('_fbc'),
    fbp: getCookie('_fbp'),
    gclid: getCookie('_gclid')
  })
});

// Etapa 2: Enviar conversão quando venda for confirmada (via CRM, webhook, etc.)
fetch('https://capi.seudominio.com/offline/cliente1', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'user@example.com',  // mesmo email da etapa 1
    event_name: 'Purchase',
    value: 250.00,
    currency: 'BRL',
    order_id: 'PED-12345'
  })
});
// O gateway recupera automaticamente o gclid/fbc do KV
```

---

## Rotas da API

| Método | Rota | Descrição |
|--------|------|-----------|
| `POST` | `/` | Evento para cliente default |
| `POST` | `/{cliente}` | Evento para cliente específico |
| `POST` | `/store` | Armazenar click IDs (fbc, fbp, gclid) |
| `POST` | `/{cliente}/offline` | Conversão offline usando click ID armazenado |
| `OPTIONS` | `*` | CORS preflight |

---

## Parâmetros da Requisição

| Campo | Tipo | Descrição |
|-------|------|-----------|
| `event_name` | string | Nome do evento (PageView, Lead, Purchase, etc.) |
| `email` | string | Email do usuário (hash aplicado automaticamente) |
| `phone` | string | Telefone com DDI (hash aplicado automaticamente) |
| `first_name` | string | Primeiro nome (hash automático) |
| `last_name` | string | Sobrenome (hash automático) |
| `fbc` | string | Click ID do Facebook (`_fbc` cookie) |
| `fbp` | string | Browser ID do Facebook (`_fbp` cookie) |
| `gclid` | string | Click ID do Google (`gclid` query param) |
| `value` | number | Valor da conversão |
| `currency` | string | Moeda (ex: `BRL`, `USD`, `ARS`) |
| `order_id` | string | ID do pedido (deduplicação) |
| `url` | string | URL da página atual |
| `external_id` | string | ID do usuário no seu sistema |

---

## Resposta

```json
{
  "success": true,
  "event_id": "lp8k2xm9a",
  "client": "cliente1",
  "meta": {
    "success": true,
    "events_received": 1,
    "fbtrace_id": "Abc123"
  },
  "google": {
    "success": true,
    "results": [...]
  },
  "emq_tips": {
    "meta": "EMQ 9-10/10",
    "google": "Enhanced: Otimo!"
  }
}
```

---

## Maximizando a Qualidade do Match

### Meta — Event Match Quality (EMQ)

O EMQ determina quão bem a Meta consegue associar o evento a um perfil. Meta: > 7/10.

| Parâmetro | Pontos | Como capturar |
|-----------|--------|---------------|
| `fbc` | +3 | `_fbc` cookie (gerado pelo Meta Pixel) |
| `fbp` | +2 | `_fbp` cookie (gerado pelo Meta Pixel) |
| `email` | +2 | Formulários de captura |
| `phone` | +1 | Formulários de captura |
| `external_id` | +1 | ID do usuário no CRM |

### Google — Enhanced Conversions

| Parâmetro | Importância | Como capturar |
|-----------|-------------|---------------|
| `gclid` | Crítico | Query param `?gclid=` nas URLs de anúncio |
| `email` | Alto | Formulários |
| `phone` | Médio | Formulários |

**Capturar gclid no site:**
```javascript
const gclid = new URLSearchParams(window.location.search).get('gclid');
if (gclid) {
  document.cookie = `_gclid=${gclid}; max-age=604800; path=/`;
}
```

---

## Adicionar Novo Cliente (Multi-tenant)

1. Adicionar o alias em `worker.js`:
```javascript
const SUPPORTED_CLIENTS = ['cliente1', 'cliente2', 'novocliente'];
```

2. Configurar secrets:
```bash
npx wrangler secret put META_PIXEL_ID_NOVOCLIENTE
npx wrangler secret put META_ACCESS_TOKEN_NOVOCLIENTE
```

3. Re-deploy:
```bash
npx wrangler deploy
```

4. Testar:
```bash
curl -X POST https://capi.seudominio.com/novocliente \
  -H "Content-Type: application/json" \
  -d '{"event_name": "PageView", "email": "test@example.com"}'
```

---

## Compliance (LGPD/GDPR)

- Todos os dados identificáveis são hasheados SHA-256 **antes** de sair do Worker
- Nenhum dado pessoal em plaintext chega às APIs da Meta ou Google
- Implemente cookie banner e envie dados apenas com consentimento
- Política de Privacidade deve mencionar o uso de conversions API

---

## Documentação Adicional

- [Setup Meta CAPI completo](docs/meta-pixel-setup.md)
- [Setup Google Ads completo](docs/google-ads-setup.md)
- [Checklist de implementação do zero](docs/checklist-implementacao.md)
- [Checklist para novo site/domínio](docs/checklist-novo-site.md)
- [Arquitetura e decisões técnicas](docs/arquitetura.md)

---

## Créditos

Desenvolvido e battle-tested em produção por [@pfranklinn](https://github.com/pfranklinn).

**Baseado em:**
- [Meta Conversions API Docs](https://developers.facebook.com/docs/marketing-api/conversions-api)
- [Google Ads Enhanced Conversions](https://support.google.com/google-ads/answer/11062876)
- [Cloudflare Workers Docs](https://developers.cloudflare.com/workers/)
