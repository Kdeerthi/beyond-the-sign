// Beyond the Sign: notification sender (Cloudflare Worker).
//
// The admin page (admin.html) posts a password and a message here. This Worker
// checks the password and then asks OneSignal to send the notification. It
// exists so the OneSignal API key never appears in the public website.
//
// Set these under the Worker's Settings > Variables and Secrets:
//   ADMIN_PASSWORD     (Secret)  password the admin types on admin.html
//   ONESIGNAL_API_KEY  (Secret)  OneSignal > Settings > Keys & IDs > App API key
//   ONESIGNAL_APP_ID   (Text)    same App ID that is in index.html
//   ALLOWED_ORIGIN     (Text)    the website's address, e.g. https://example.com
//   ONESIGNAL_SEGMENT  (Text, optional) defaults to "Total Subscriptions"

const MAX_TITLE = 80;
const MAX_MESSAGE = 300;

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    const reply = (status, data) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return reply(405, { error: 'Use POST.' });

    if (!env.ADMIN_PASSWORD || !env.ONESIGNAL_API_KEY || !env.ONESIGNAL_APP_ID) {
      return reply(500, { error: 'The sender is not fully set up yet (missing settings on the Worker).' });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return reply(400, { error: 'Request was not valid JSON.' });
    }

    if (!(await sameText(String(body.password ?? ''), env.ADMIN_PASSWORD))) {
      await new Promise((resolve) => setTimeout(resolve, 1000)); // slow down guessing
      return reply(401, { error: 'Wrong password.' });
    }

    const title = String(body.title ?? '').trim();
    const message = String(body.message ?? '').trim();
    const link = String(body.url ?? '').trim();
    if (!message) return reply(400, { error: 'Write a message first.' });
    if (title.length > MAX_TITLE) return reply(400, { error: `Title is over ${MAX_TITLE} characters.` });
    if (message.length > MAX_MESSAGE) return reply(400, { error: `Message is over ${MAX_MESSAGE} characters.` });
    if (link && !/^https:\/\//i.test(link)) return reply(400, { error: 'The link must start with https://' });

    // "Check password" button on the admin page: verify without sending anything.
    if (body.dryRun) return reply(200, { ok: true, dryRun: true });

    const payload = {
      app_id: env.ONESIGNAL_APP_ID,
      target_channel: 'push',
      included_segments: [env.ONESIGNAL_SEGMENT || 'Total Subscriptions'],
      headings: { en: title || 'Beyond the Sign' },
      contents: { en: message },
    };
    if (link) payload.url = link;

    let result = {};
    let res;
    try {
      res = await fetch('https://api.onesignal.com/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Key ${env.ONESIGNAL_API_KEY}` },
        body: JSON.stringify(payload),
      });
      result = await res.json().catch(() => ({}));
    } catch {
      return reply(502, { error: 'Could not reach OneSignal. Try again.' });
    }

    if (!res.ok || !result.id) {
      const detail = Array.isArray(result.errors) ? result.errors.join(' ') : JSON.stringify(result.errors ?? result);
      return reply(502, { error: `OneSignal did not send it: ${detail}` });
    }
    return reply(200, { ok: true, id: result.id });
  },
};

// Compare two strings without leaking where they differ.
async function sameText(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
