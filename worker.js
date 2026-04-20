/**
 * Universal CAPI Gateway — Cloudflare Worker (Multi-Tenant)
 *
 * Recebe eventos do browser/servidor e envia para:
 * - Meta Conversions API (CAPI)
 * - Google Ads Enhanced Conversions
 *
 * Suporta conversões offline via KV storage.
 *
 * ROTAS:
 * - POST /                      → Evento para cliente default
 * - POST /{cliente}             → Evento para cliente específico
 * - POST /store                 → Armazena click IDs (fbc, fbp, gclid)
 * - POST /{cliente}/offline     → Conversão offline (recupera click IDs do KV)
 *
 * SECRETS (Cloudflare Dashboard > Workers > Settings > Variables):
 *
 * Meta por cliente:
 *   META_PIXEL_ID_{CLIENTE}         ex: META_PIXEL_ID_CLIENTE1
 *   META_ACCESS_TOKEN_{CLIENTE}     ex: META_ACCESS_TOKEN_CLIENTE1
 *
 * Meta global (fallback):
 *   META_PIXEL_ID
 *   META_ACCESS_TOKEN
 *
 * Google Ads (opcional):
 *   GOOGLE_ADS_CUSTOMER_ID          sem hifens (ex: 1234567890)
 *   GOOGLE_ADS_CONVERSION_ACTION_ID
 *   GOOGLE_ADS_DEVELOPER_TOKEN
 *   GOOGLE_ADS_ACCESS_TOKEN         renovar a cada 60 dias
 *
 * KV Namespace (wrangler.toml):
 *   CLICK_IDS  → binding do KV namespace para conversões offline
 *
 * Deploy: npx wrangler deploy
 */

const META_API_VERSION = 'v21.0';
const META_API_URL = 'https://graph.facebook.com';
const GOOGLE_ADS_API_URL = 'https://googleads.googleapis.com/v18';

// Adicione seus clientes aqui
const SUPPORTED_CLIENTS = ['cliente1', 'cliente2'];

// CORS — ajuste a origem se quiser restringir
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const clientFromPath = extractClientFromPath(pathname);

    // Rota: POST /store
    if (request.method === 'POST' && pathname === '/store') {
      return handleStore(request, env);
    }

    // Rota: POST /{cliente}/store
    if (request.method === 'POST' && clientFromPath && pathname.endsWith('/store')) {
      return handleStore(request, env, clientFromPath);
    }

    // Rota: POST /offline/{cliente} (legado)
    if (request.method === 'POST' && pathname.startsWith('/offline/')) {
      const cliente = pathname.split('/')[2];
      return handleOffline(request, env, cliente);
    }

    // Rota: POST /{cliente}/offline
    if (request.method === 'POST' && clientFromPath && pathname.endsWith('/offline')) {
      return handleOffline(request, env, clientFromPath);
    }

    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: corsHeaders });
    }

    try {
      const body = await request.json();
      const clientIp = getClientIp(request);
      const clientId = clientFromPath || body.client_id || null;

      const results = {
        meta: null,
        google: null,
        event_id: body.event_id || generateEventId(),
        client: clientId || 'default',
      };

      const metaCreds = resolveMetaCredentials(env, clientId);

      // === META CAPI ===
      const sendToMetaEnabled =
        body.send_to?.includes('meta') ||
        body.send_to_meta !== false ||
        (!body.send_to && (metaCreds.pixelId || body.pixel_id));

      if (sendToMetaEnabled) {
        try {
          results.meta = await sendToMeta(body, env, clientIp, request, metaCreds);
        } catch (e) {
          results.meta = { error: e.message };
        }
      }

      // === GOOGLE ADS ===
      const sendToGoogleEnabled =
        body.send_to?.includes('google') ||
        body.send_to_google === true ||
        (env.GOOGLE_ADS_CUSTOMER_ID && body.gclid);

      if (sendToGoogleEnabled) {
        try {
          results.google = await sendToGoogle(body, env, clientIp);
        } catch (e) {
          results.google = { error: e.message };
        }
      }

      return jsonResponse({
        success: true,
        event_id: results.event_id,
        client: results.client,
        meta: results.meta,
        google: results.google,
        emq_tips: getEMQTips(body),
      });

    } catch (error) {
      console.error('CAPI Gateway Error:', error);
      return jsonResponse({ error: error.message }, 500);
    }
  }
};

// ==================== STORE (offline step 1) ====================

async function handleStore(request, env, clientId = null) {
  try {
    const body = await request.json();
    const { email, fbc, fbp, gclid, url } = body;

    if (!email) {
      return jsonResponse({ error: 'email required for /store' }, 400);
    }

    if (!env.CLICK_IDS) {
      return jsonResponse({ error: 'KV namespace CLICK_IDS not configured' }, 500);
    }

    const key = `email:${normalizeEmail(email)}`;
    const stored = { fbc, fbp, gclid, url, ts: Date.now(), client: clientId };
    await env.CLICK_IDS.put(key, JSON.stringify(stored), { expirationTtl: 86400 * 30 }); // 30 dias

    return jsonResponse({ success: true, stored: { email: normalizeEmail(email), fbc: !!fbc, fbp: !!fbp, gclid: !!gclid } });
  } catch (error) {
    return jsonResponse({ error: error.message }, 500);
  }
}

// ==================== OFFLINE (offline step 2) ====================

async function handleOffline(request, env, clientId) {
  try {
    const body = await request.json();
    const { email } = body;

    if (!email) {
      return jsonResponse({ error: 'email required for offline conversion' }, 400);
    }

    if (!env.CLICK_IDS) {
      return jsonResponse({ error: 'KV namespace CLICK_IDS not configured' }, 500);
    }

    // Recuperar click IDs armazenados
    const key = `email:${normalizeEmail(email)}`;
    const stored = await env.CLICK_IDS.get(key, 'json');

    if (!stored) {
      return jsonResponse({ error: 'No click IDs found for this email. Store them first via /store.' }, 404);
    }

    // Montar evento com dados do storage
    const eventData = {
      ...body,
      fbc: body.fbc || stored.fbc,
      fbp: body.fbp || stored.fbp,
      gclid: body.gclid || stored.gclid,
      url: body.url || stored.url,
      event_id: body.event_id || generateEventId(),
    };

    const results = { event_id: eventData.event_id, cliente: clientId };
    const metaCreds = resolveMetaCredentials(env, clientId);

    if (metaCreds.pixelId) {
      try {
        results.meta = await sendToMeta(eventData, env, '', request, metaCreds);
      } catch (e) {
        results.meta = { error: e.message };
      }
    }

    if (env.GOOGLE_ADS_CUSTOMER_ID && stored.gclid) {
      try {
        results.google = await sendToGoogle(eventData, env, '');
      } catch (e) {
        results.google = { error: e.message };
      }
    }

    return jsonResponse({ success: true, event_id: results.event_id, cliente: results.cliente, meta: results.meta, google: results.google, click_data: stored });

  } catch (error) {
    return jsonResponse({ error: error.message }, 500);
  }
}

// ==================== META ====================

function resolveMetaCredentials(env, clientId = null) {
  if (clientId) {
    const clientUpper = clientId.toUpperCase();
    const pixelId = env[`META_PIXEL_ID_${clientUpper}`];
    const accessToken = env[`META_ACCESS_TOKEN_${clientUpper}`];
    if (pixelId && accessToken) return { pixelId, accessToken, client: clientId };
  }
  return { pixelId: env.META_PIXEL_ID, accessToken: env.META_ACCESS_TOKEN, client: 'default' };
}

async function sendToMeta(body, env, clientIp, request, metaCreds = null) {
  const creds = metaCreds || resolveMetaCredentials(env);
  const pixelId = body.pixel_id || creds.pixelId;
  const accessToken = body.meta_access_token || creds.accessToken;

  if (!pixelId) return { skipped: 'No pixel_id', client: creds.client };
  if (!accessToken) return { skipped: 'No access_token', client: creds.client };

  const eventData = await buildMetaEvent(body, clientIp, request);
  const url = `${META_API_URL}/${META_API_VERSION}/${pixelId}/events?access_token=${accessToken}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: [eventData] }),
  });

  const result = await response.json();

  if (!response.ok) throw new Error(result.error?.message || 'Meta API error');

  return { success: true, events_received: result.events_received, fbtrace_id: result.fbtrace_id, client: creds.client };
}

async function buildMetaEvent(body, clientIp, request) {
  const now = Math.floor(Date.now() / 1000);
  const userData = {
    client_ip_address: clientIp,
    client_user_agent: body.user_agent || request.headers?.get('User-Agent') || '',
  };

  // fbc/fbp — NÃO hasheados (são click IDs, não PII)
  if (body.fbc) userData.fbc = body.fbc;
  if (body.fbp) userData.fbp = body.fbp;

  // PII — hasheados automaticamente
  if (body.email) userData.em = await hashIfNeeded(normalizeEmail(body.email));
  if (body.phone) userData.ph = await hashIfNeeded(normalizePhone(body.phone));
  if (body.first_name) userData.fn = await hashIfNeeded(body.first_name.toLowerCase().trim());
  if (body.last_name) userData.ln = await hashIfNeeded(body.last_name.toLowerCase().trim());
  if (body.external_id) userData.external_id = await hashIfNeeded(body.external_id);
  if (body.city) userData.ct = await hashIfNeeded(body.city.toLowerCase().replace(/\s/g, ''));
  if (body.state) userData.st = await hashIfNeeded(body.state.toLowerCase());
  if (body.zip) userData.zp = await hashIfNeeded(body.zip.replace(/\s/g, ''));
  if (body.country) userData.country = await hashIfNeeded(body.country.toLowerCase());

  const event = {
    event_name: body.event_name || 'PageView',
    event_time: body.event_time || now,
    event_id: body.event_id || generateEventId(),
    event_source_url: body.url || '',
    action_source: 'website',
    user_data: userData,
  };

  if (body.value || body.currency || body.content_ids) {
    event.custom_data = {};
    if (body.value) event.custom_data.value = parseFloat(body.value);
    if (body.currency) event.custom_data.currency = body.currency || 'BRL';
    if (body.content_ids) event.custom_data.content_ids = Array.isArray(body.content_ids) ? body.content_ids : [body.content_ids];
    if (body.content_type) event.custom_data.content_type = body.content_type;
    if (body.content_name) event.custom_data.content_name = body.content_name;
    if (body.num_items) event.custom_data.num_items = parseInt(body.num_items);
  }

  return event;
}

// ==================== GOOGLE ADS ====================

async function sendToGoogle(body, env, clientIp) {
  const customerId = body.google_customer_id || env.GOOGLE_ADS_CUSTOMER_ID;
  const conversionActionId = body.google_conversion_action_id || env.GOOGLE_ADS_CONVERSION_ACTION_ID;
  const developerToken = body.google_developer_token || env.GOOGLE_ADS_DEVELOPER_TOKEN;
  const accessToken = body.google_access_token || env.GOOGLE_ADS_ACCESS_TOKEN;

  if (!customerId) return { skipped: 'No customer_id' };
  if (!developerToken) return { skipped: 'No developer_token' };
  if (!accessToken) return { skipped: 'No access_token' };
  if (!body.gclid && !body.email) return { skipped: 'Need gclid or email for Google Ads' };

  const conversionData = await buildGoogleConversion(body, conversionActionId, customerId);
  const url = `${GOOGLE_ADS_API_URL}/customers/${customerId}:uploadClickConversions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`,
      'developer-token': developerToken,
    },
    body: JSON.stringify(conversionData),
  });

  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || 'Google Ads API error');

  return { success: true, results: result.results };
}

async function buildGoogleConversion(body, conversionActionId, customerId) {
  const now = new Date().toISOString();
  const clickConversion = {
    conversionAction: `customers/${customerId}/conversionActions/${conversionActionId}`,
    conversionDateTime: body.conversion_time || now,
  };

  if (body.gclid) clickConversion.gclid = body.gclid;
  if (body.order_id || body.event_id) clickConversion.orderId = body.order_id || body.event_id;
  if (body.value) {
    clickConversion.conversionValue = parseFloat(body.value);
    clickConversion.currencyCode = body.currency || 'BRL';
  }

  const userIdentifiers = [];
  if (body.email) userIdentifiers.push({ userIdentifierSource: 'FIRST_PARTY', hashedEmail: await sha256(normalizeEmail(body.email)) });
  if (body.phone) userIdentifiers.push({ userIdentifierSource: 'FIRST_PARTY', hashedPhoneNumber: await sha256(normalizePhone(body.phone)) });
  if (body.first_name && body.last_name && body.zip && body.country) {
    userIdentifiers.push({
      userIdentifierSource: 'FIRST_PARTY',
      addressInfo: {
        hashedFirstName: await sha256(body.first_name.toLowerCase().trim()),
        hashedLastName: await sha256(body.last_name.toLowerCase().trim()),
        countryCode: body.country.toUpperCase(),
        postalCode: body.zip.replace(/\s/g, ''),
      },
    });
  }

  if (userIdentifiers.length > 0) clickConversion.userIdentifiers = userIdentifiers;

  return { conversions: [clickConversion], partialFailure: true };
}

// ==================== UTILITIES ====================

function extractClientFromPath(pathname) {
  const parts = pathname.split('/').filter(p => p);
  if (parts.length > 0 && SUPPORTED_CLIENTS.includes(parts[0].toLowerCase())) {
    return parts[0].toLowerCase();
  }
  return null;
}

function getClientIp(request) {
  return request.headers.get('CF-Connecting-IP') ||
         request.headers.get('X-Forwarded-For')?.split(',')[0] ||
         '';
}

function generateEventId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

function isHashed(value) {
  return /^[a-f0-9]{64}$/i.test(value);
}

async function hashIfNeeded(value) {
  if (!value) return null;
  if (isHashed(value)) return value; // já está hasheado
  return await sha256(value);
}

function normalizeEmail(email) {
  return email.toLowerCase().trim();
}

function normalizePhone(phone) {
  return phone.replace(/\D/g, '');
}

async function sha256(message) {
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });
}

function getEMQTips(body) {
  const tips = { meta: null, google: null };

  const metaParams = [];
  if (body.email) metaParams.push('email');
  if (body.phone) metaParams.push('phone');
  if (body.fbc) metaParams.push('fbc');
  if (body.fbp) metaParams.push('fbp');
  if (body.external_id) metaParams.push('external_id');

  if (metaParams.length >= 4) tips.meta = 'EMQ 9-10/10 - Excelente!';
  else if (metaParams.length >= 3) tips.meta = 'EMQ 7-8/10 - Bom';
  else if (metaParams.length >= 2) tips.meta = 'EMQ 5-6/10 - Adicione email ou fbc';
  else tips.meta = 'EMQ 3-4/10 - Faltam dados (adicione email + fbc)';

  const googleParams = [];
  if (body.gclid) googleParams.push('gclid');
  if (body.email) googleParams.push('email');
  if (body.phone) googleParams.push('phone');
  if (body.first_name && body.last_name) googleParams.push('name');

  if (googleParams.includes('gclid') && googleParams.length >= 2) tips.google = 'Enhanced: Otimo!';
  else if (googleParams.includes('gclid')) tips.google = 'Enhanced: Bom - Adicione email/phone';
  else if (googleParams.includes('email')) tips.google = 'Enhanced: Ok - Sem gclid (organico?)';
  else tips.google = 'Enhanced: Baixo - Precisa gclid ou email';

  return tips;
}
