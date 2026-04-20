# Checklist: Tracking Completo do Zero

**Tempo estimado:** 2-4 horas (primeira vez)

---

## Fase 1 — Preparação (15min)

- [ ] Conta Cloudflare criada (gratuita funciona para começar)
- [ ] Wrangler CLI instalado: `npm install -g wrangler && wrangler login`
- [ ] Acesso ao Meta Business Manager
- [ ] Acesso ao Google Ads
- [ ] Domínio configurado no Cloudflare (para DNS)

---

## Fase 2 — Deploy do CAPI Gateway (20min)

```bash
git clone https://github.com/pfranklinn/capi-gateway-template.git
cd capi-gateway-template
npm install

# Criar KV namespace para conversões offline
npm run kv:create
# Copiar o "id" gerado

# Configurar wrangler.toml
cp wrangler.toml.example wrangler.toml
# Editar: account_id e kv_namespaces.id

# Deploy
npm run deploy
# Anote a URL: https://capi-gateway.SEU_SUBDOMINIO.workers.dev
```

---

## Fase 3 — Configurar Meta CAPI (30min)

### Obter Pixel ID e Access Token

1. **Meta Business Manager** → https://business.facebook.com/events_manager2/
2. Data Sources → Pixels → Selecionar/criar pixel
3. Settings → Conversions API → **Generate Access Token**
4. Copiar: Pixel ID (15 dígitos) e Access Token (começa com "EAAG...")

### Configurar secrets no Cloudflare

```bash
# Substitua CLIENTE pelo seu identificador (ex: meusite)
npx wrangler secret put META_PIXEL_ID_CLIENTE
# Cole o Pixel ID e Enter

npx wrangler secret put META_ACCESS_TOKEN_CLIENTE
# Cole o Access Token e Enter
```

### Adicionar cliente no worker.js

```javascript
// Em worker.js, linha SUPPORTED_CLIENTS
const SUPPORTED_CLIENTS = ['cliente'];  // adicionar seu cliente aqui
```

```bash
npm run deploy  # re-deploy
```

### Verificar domínio no Meta

1. Business Settings → Brand Safety → Domains
2. Adicionar: `seudominio.com`
3. Adicionar: `capi.seudominio.com` (se for usar domínio próprio)
4. Verificar via DNS TXT record

---

## Fase 4 — Configurar Google Ads (45min)

### 4.1 Criar Conversion Action

1. Google Ads → Ferramentas → Medição → Conversões
2. Nova ação → Website
3. Nome: "Reserva" | Categoria: "Purchase" | Valor: Variável
4. Anotar **Conversion Action ID** (no URL após criação)

### 4.2 Obter credenciais da API

1. **Customer ID**: Google Ads → Configurações da conta (formato 123-456-7890, remover hifens)
2. **Developer Token**: Google Ads → API Center → Solicitar (pode demorar 24h para aprovação)
3. **OAuth Access Token**: Google Cloud Console → APIs & Services → Credentials → Criar OAuth 2.0

### 4.3 Configurar secrets

```bash
npx wrangler secret put GOOGLE_ADS_CUSTOMER_ID       # sem hifens
npx wrangler secret put GOOGLE_ADS_CONVERSION_ACTION_ID
npx wrangler secret put GOOGLE_ADS_DEVELOPER_TOKEN
npx wrangler secret put GOOGLE_ADS_ACCESS_TOKEN      # renovar a cada 60 dias!
```

### 4.4 Ativar Auto-Tagging

Google Ads → Configurações → Conta → Auto-tagging: **ON** (obrigatório para gclid)

---

## Fase 5 — Instalar no Site (30min)

### 5.1 Meta Pixel (browser) + Captura de cookies

```html
<!-- No <head> de todas as páginas -->
<script>
!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window, document,'script',
'https://connect.facebook.net/en_US/fbevents.js');
fbq('init', 'SEU_PIXEL_ID');
fbq('track', 'PageView');
</script>
```

### 5.2 Capturar gclid (Google Ads)

```javascript
// No <head>, após o pixel do Meta
(function() {
  var params = new URLSearchParams(window.location.search);
  var gclid = params.get('gclid');
  if (gclid) {
    document.cookie = '_gclid=' + gclid + '; max-age=604800; path=/; SameSite=Lax';
  }
})();
```

### 5.3 Helper function para envio

```javascript
function getCookie(name) {
  var v = document.cookie.match('(^|;) ?' + name + '=([^;]*)(;|$)');
  return v ? v[2] : null;
}

async function sendToCAPI(eventData, clienteId) {
  var url = 'https://capi.seudominio.com/' + (clienteId || '');
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, eventData, {
      fbc: getCookie('_fbc'),
      fbp: getCookie('_fbp'),
      gclid: getCookie('_gclid'),
      url: window.location.href,
      user_agent: navigator.userAgent
    }))
  }).then(r => r.json());
}
```

### 5.4 Disparar eventos de conversão

```javascript
// Lead (formulário)
document.querySelector('form').addEventListener('submit', function(e) {
  sendToCAPI({
    event_name: 'Lead',
    email: document.querySelector('[name=email]').value
  }, 'meu-cliente');
});

// Purchase (reserva confirmada)
sendToCAPI({
  event_name: 'Purchase',
  email: userEmail,
  value: 250.00,
  currency: 'BRL',
  order_id: 'PED-12345'
}, 'meu-cliente');
```

---

## Fase 6 — Conversões Offline (30min)

### Armazenar click IDs no formulário

```javascript
// Quando usuário preenche formulário (antes de confirmar reserva)
document.querySelector('form').addEventListener('submit', function(e) {
  var email = document.querySelector('[name=email]').value;

  // Disparar Lead (conversão online)
  sendToCAPI({ event_name: 'Lead', email: email }, 'meu-cliente');

  // Armazenar click IDs para conversão offline futura
  fetch('https://capi.seudominio.com/meu-cliente/store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: email,
      fbc: getCookie('_fbc'),
      fbp: getCookie('_fbp'),
      gclid: getCookie('_gclid')
    })
  });
});
```

### Enviar conversão offline (via CRM/webhook)

```javascript
// Quando reserva for confirmada (do seu backend/CRM)
fetch('https://capi.seudominio.com/meu-cliente/offline', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'user@example.com',  // mesmo email do formulário
    event_name: 'Purchase',
    value: 350.00,
    currency: 'BRL',
    order_id: 'RES-12345'
  })
});
// O gateway recupera o gclid/fbc do KV automaticamente
```

---

## Fase 7 — Testes e Validação (30min)

### 7.1 Testar CAPI Gateway

```bash
curl -X POST https://capi.seudominio.com/meu-cliente \
  -H "Content-Type: application/json" \
  -d '{
    "event_name": "PageView",
    "email": "test@example.com",
    "url": "https://seusite.com/"
  }'

# Esperado:
# {"success":true, "event_id":"...", "meta":{"success":true,...}, "emq_tips":{...}}
```

### 7.2 Validar Meta Events Manager

1. https://business.facebook.com/events_manager2/
2. Selecionar pixel → Test Events
3. Ver eventos chegando em tempo real

### 7.3 Validar Google Ads

1. Google Ads → Ferramentas → Conversões
2. Aguardar 3h para aparecer (delay normal)
3. Verificar "Enhanced Conversions" ativo (ícone verde)

### 7.4 Verificar EMQ

No Events Manager, Event Match Quality deve ser:
- **> 7/10:** Bom
- **> 9/10:** Excelente (meta)
- **< 5/10:** Problemas — adicionar `fbc` e `email`

---

## Fase 8 — Domínio Próprio (10min)

```bash
# No wrangler.toml, adicionar:
routes = [
  { pattern = "capi.seudominio.com/*", zone_name = "seudominio.com" }
]

npm run deploy
```

No Cloudflare DNS:
- Tipo: CNAME
- Nome: capi
- Target: capi-gateway.SEU_SUBDOMINIO.workers.dev
- Proxy: ON (laranja)

---

## Checklist Final

- [ ] CAPI Gateway rodando e respondendo
- [ ] Secrets configurados (Meta + Google)
- [ ] Meta Pixel instalado no browser
- [ ] gclid sendo capturado da URL
- [ ] eventos `Lead` e `Purchase` disparando
- [ ] `/store` armazenando click IDs
- [ ] `/offline` funcionando (teste com email real)
- [ ] EMQ > 7/10 no Events Manager
- [ ] Conversões aparecendo no Google Ads
- [ ] Domínio próprio configurado (opcional)
- [ ] Cookie banner e LGPD configurados
