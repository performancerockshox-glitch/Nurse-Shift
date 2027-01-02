/**
 * Login Security Email Alert Service (Zero External Dependencies)
 * ส่งแจ้งเตือนความปลอดภัยเมื่อมีผู้เข้าสู่ระบบหรือบัญชีถูกล็อกครบ 5 ครั้ง
 *  - ช่องทางหลัก (แนะนำสำหรับ Railway): Resend HTTPS API (RESEND_API_KEY, ALERT_EMAIL_FROM)
 *  - ช่องทางสำรอง: Custom Webhook URL (EMAIL_WEBHOOK_URL, EMAIL_WEBHOOK_SECRET)
 *  - ทำงานแบบ Non-Blocking (Fire-and-Forget) ไม่บล็อกความเร็วการ Login
 *  - บันทึกประวัติครบลงตาราง notification_outbox (channel='EMAIL')
 *  - ห้ามส่ง Password / PIN / Session Token หรือคืนค่า API Key เต็มออกทาง API เด็ดขาด
 */

const {
  THAI_UTC_OFFSET_MS,
  EXTERNAL_SERVICE_URLS,
  loadLoginEmailAlertPolicy,
  resolveHospitalName,
  isValidEmailAddress
} = require('../config/rosterPolicy');

const DEFAULT_FROM_ADDRESS = 'Smart Nurse Roster <onboarding@resend.dev>';
const REQUEST_TIMEOUT_MS = 8000;
const cooldownCache = new Map();

const BLOCKED_METADATA_HOSTS = Object.freeze(new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata',
  '[fd00:ec2::254]',
  'fd00:ec2::254'
]));

function validateSafeWebhookUrl(rawUrl) {
  const cleanUrl = String(rawUrl || '').trim();
  if (!cleanUrl) return { valid: false, reason: 'ไม่ได้ตั้งค่า EMAIL_WEBHOOK_URL' };
  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch (urlErr) {
    return { valid: false, reason: 'รูปแบบ EMAIL_WEBHOOK_URL ไม่ถูกต้อง' };
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'https:' && proto !== 'http:') {
    return { valid: false, reason: 'EMAIL_WEBHOOK_URL รองรับเฉพาะ https:// หรือ http:// เท่านั้น' };
  }
  const hostLower = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(hostLower) || hostLower.startsWith('169.254.')) {
    return { valid: false, reason: 'ไม่อนุญาตให้เชื่อมต่อที่อยู่ Cloud Metadata / Link-Local (SSRF Guard)' };
  }
  const isProd = String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const allowHttp = String(process.env.ALLOW_HTTP_WEBHOOK || '').trim().toLowerCase() === 'true';
  if (isProd && proto !== 'https:' && !allowHttp) {
    return { valid: false, reason: 'ในโหมด Production บังคับให้ EMAIL_WEBHOOK_URL ใช้โปรโตคอล https:// เท่านั้น' };
  }
  return { valid: true, url: parsed.toString(), host: parsed.host };
}

function maskSecretHint(secret) {
  const strVal = String(secret || '').trim();
  if (!strVal) return '';
  if (strVal.length <= 6) return '••••••';
  return `${strVal.slice(0, 3)}••••${strVal.slice(-4)}`;
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatThaiTimestamp(isoStr = null) {
  const dt = isoStr ? new Date(isoStr) : new Date();
  const thaiMs = dt.getTime() + THAI_UTC_OFFSET_MS;
  const dateObj = new Date(thaiMs);
  const pad = (n) => String(n).padStart(2, '0');
  const beYear = dateObj.getUTCFullYear() + 543;
  return `${pad(dateObj.getUTCDate())}/${pad(dateObj.getUTCMonth() + 1)}/${beYear} ${pad(dateObj.getUTCHours())}:${pad(dateObj.getUTCMinutes())}:${pad(dateObj.getUTCSeconds())} น.`;
}

function getEmailProviderStatus() {
  const resendKey = String(process.env.RESEND_API_KEY || '').trim();
  const webhookUrl = String(process.env.EMAIL_WEBHOOK_URL || '').trim();
  const fromAddress = String(process.env.ALERT_EMAIL_FROM || DEFAULT_FROM_ADDRESS).trim() || DEFAULT_FROM_ADDRESS;
  const envDefaultRecipient = String(process.env.ALERT_EMAIL_TO || '').trim();

  if (resendKey) {
    return {
      configured: true,
      provider: 'RESEND',
      fromAddress,
      maskedHint: maskSecretHint(resendKey),
      envDefaultRecipient
    };
  }
  if (webhookUrl) {
    let hostLabel = 'configured';
    try { hostLabel = new URL(webhookUrl).host; } catch (urlErr) { /* fallback to generic 'configured' label */ }
    return {
      configured: true,
      provider: 'WEBHOOK',
      fromAddress,
      maskedHint: hostLabel,
      envDefaultRecipient
    };
  }
  return {
    configured: false,
    provider: 'NONE',
    fromAddress,
    maskedHint: '',
    envDefaultRecipient
  };
}

function resolveEffectiveRecipients(policy) {
  const list = Array.isArray(policy?.recipients) ? policy.recipients.filter(isValidEmailAddress) : [];
  if (list.length > 0) return list;
  const envFallback = String(process.env.ALERT_EMAIL_TO || '')
    .split(/[,;\n\r]+/)
    .map(x => x.trim().toLowerCase())
    .filter(isValidEmailAddress);
  return [...new Set(envFallback)].slice(0, 10);
}

function buildEmailContent({ hospitalName, eventType, sourceChannel, username, displayName, staffId, rbacRole, unitName, ipAddress, userAgent, note, occurredAtThai }) {
  const isLockout = eventType === 'LOGIN_LOCKOUT';
  const isTest = eventType === 'LOGIN_ALERT_TEST';
  const badgeText = isTest ? 'ทดสอบระบบ' : (isLockout ? 'แจ้งเตือนความปลอดภัย (บัญชีถูกล็อก)' : 'เข้าสู่ระบบสำเร็จ');
  const badgeColor = isLockout ? '#dc2626' : (isTest ? '#0284c7' : '#16a34a');
  const subjectPrefix = isTest ? '[TEST]' : (isLockout ? '[SECURITY LOCKOUT]' : '[LOGIN]');
  const whoLabel = displayName || username || staffId || 'ไม่ระบุ';
  const subject = `${subjectPrefix} ${hospitalName} — ${whoLabel} (${rbacRole || '-'})`;

  const safeRows = [
    ['เหตุการณ์', badgeText],
    ['หน่วยงาน', hospitalName],
    ['ชื่อ-นามสกุล', whoLabel],
    ['Username / รหัส', `${username || '-'}${staffId && staffId !== username ? ` (${staffId})` : ''}`],
    ['บทบาทสิทธิ์ (Role)', rbacRole || '-'],
    ['หอผู้ป่วย / แผนก', unitName || '-'],
    ['ช่องทาง', sourceChannel || '-'],
    ['เวลา (โซนไทย)', occurredAtThai],
    ['IP Address', ipAddress || '-'],
    ['อุปกรณ์ / เบราว์เซอร์', String(userAgent || '-').slice(0, 140)]
  ];
  if (note) safeRows.push(['หมายเหตุ', note]);

  const text = safeRows.map(([k, v]) => `${k}: ${v}`).join('\n');
  const rowsHtml = safeRows.map(([k, v]) => `
    <tr>
      <td style="padding:7px 12px; border-bottom:1px solid #e2e8f0; color:#475569; font-weight:600; width:170px; font-size:13px;">${escapeHtml(k)}</td>
      <td style="padding:7px 12px; border-bottom:1px solid #e2e8f0; color:#0f172a; font-size:13px;">${escapeHtml(v)}</td>
    </tr>
  `).join('');

  const html = `
    <div style="font-family: 'Sukhumvit Set', 'Noto Sans Thai', Arial, sans-serif; max-width:600px; margin:0 auto; border:1px solid #e2e8f0; border-radius:12px; overflow:hidden; background:#ffffff;">
      <div style="background:${badgeColor}; color:#ffffff; padding:14px 18px;">
        <div style="font-size:12px; opacity:0.9;">${escapeHtml(hospitalName)} • Smart Nurse Roster</div>
        <div style="font-size:16px; font-weight:700; margin-top:2px;">${escapeHtml(badgeText)}</div>
      </div>
      <div style="padding:14px 18px;">
        <table style="width:100%; border-collapse:collapse;">
          ${rowsHtml}
        </table>
        <div style="margin-top:12px; font-size:11.5px; color:#64748b;">
          อีเมลนี้ส่งอัตโนมัติจากระบบแจ้งเตือนความปลอดภัย (ไม่มีการแนบรหัสผ่าน, PIN หรือ Token ใดๆ)
        </div>
      </div>
    </div>
  `.trim();

  return { subject, text, html };
}

async function sendViaEmailProvider({ recipients, subject, html, text, eventType, meta }) {
  const status = getEmailProviderStatus();
  if (!status.configured) {
    return {
      ok: false,
      provider: 'NONE',
      error: 'ยังไม่ได้ตั้งค่า RESEND_API_KEY หรือ EMAIL_WEBHOOK_URL ใน Environment Variables'
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    if (status.provider === 'RESEND') {
      const resendKey = String(process.env.RESEND_API_KEY || '').trim();
      const resp = await fetch(EXTERNAL_SERVICE_URLS.RESEND_EMAILS_API, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: status.fromAddress,
          to: recipients,
          subject,
          html,
          text
        }),
        signal: controller.signal
      });
      const rawText = await resp.text();
      if (!resp.ok) {
        return { ok: false, provider: 'RESEND', error: `Resend HTTP ${resp.status}: ${rawText.slice(0, 180)}` };
      }
      let id = '';
      try { id = JSON.parse(rawText)?.id || ''; } catch (parseErr) { /* Resend response id is optional metadata */ }
      return { ok: true, provider: 'RESEND', messageId: id };
    }

    const webhookUrl = String(process.env.EMAIL_WEBHOOK_URL || '').trim();
    const hookGuard = validateSafeWebhookUrl(webhookUrl);
    if (!hookGuard.valid) {
      return { ok: false, provider: 'WEBHOOK', error: hookGuard.reason };
    }
    const webhookSecret = String(process.env.EMAIL_WEBHOOK_SECRET || '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (webhookSecret) headers['X-Webhook-Secret'] = webhookSecret;

    const resp = await fetch(hookGuard.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        event_type: eventType,
        from: status.fromAddress,
        to: recipients,
        subject,
        html,
        text,
        meta: meta || {}
      }),
      signal: controller.signal
    });
    const rawText = await resp.text();
    if (!resp.ok) {
      return { ok: false, provider: 'WEBHOOK', error: `Webhook HTTP ${resp.status}: ${rawText.slice(0, 180)}` };
    }
    return { ok: true, provider: 'WEBHOOK', messageId: '' };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? `หมดเวลาเชื่อมต่อ (${REQUEST_TIMEOUT_MS}ms)` : (err?.message || 'ส่งอีเมลไม่สำเร็จ');
    return { ok: false, provider: status.provider, error: msg.slice(0, 220) };
  } finally {
    clearTimeout(timer);
  }
}

async function deliverAndRecordAlert({
  storage,
  config,
  eventType,
  outboxEventType,
  recipients,
  sourceChannel,
  username,
  displayName,
  staffId,
  rbacRole,
  unitId,
  unitName,
  ipAddress,
  userAgent,
  note
}) {
  const hospitalName = resolveHospitalName(storage, config);
  const occurredAtThai = formatThaiTimestamp();
  const { subject, text, html } = buildEmailContent({
    hospitalName,
    eventType,
    sourceChannel,
    username,
    displayName,
    staffId,
    rbacRole,
    unitName,
    ipAddress,
    userAgent,
    note,
    occurredAtThai
  });

  const outboxRow = storage.enqueueNotification({
    event_type: outboxEventType,
    channel: 'EMAIL',
    recipient_staff_id: null,
    unit_id: unitId || null,
    title: subject,
    message: text,
    payload: {
      recipients,
      source_channel: sourceChannel || '-',
      username: username || '',
      display_name: displayName || '',
      staff_id: staffId || '',
      rbac_role: rbacRole || '',
      unit_name: unitName || '',
      ip_address: ipAddress || '',
      occurred_at_thai: occurredAtThai
    }
  });

  const sendRes = await sendViaEmailProvider({
    recipients,
    subject,
    html,
    text,
    eventType: outboxEventType,
    meta: {
      notification_id: outboxRow.notification_id,
      username: username || '',
      rbac_role: rbacRole || '',
      source_channel: sourceChannel || '',
      ip_address: ipAddress || ''
    }
  });

  storage.updateNotificationStatus(outboxRow.notification_id, {
    status: sendRes.ok ? 'SENT' : 'FAILED',
    last_error: sendRes.ok ? '' : (sendRes.error || 'Unknown error')
  });

  return {
    notification_id: outboxRow.notification_id,
    ...sendRes,
    recipients
  };
}

function dispatchLoginSecurityAlert({
  storage,
  config,
  eventType = 'LOGIN_SUCCESS',
  sourceChannel = 'WEB',
  username = '',
  displayName = '',
  staffId = '',
  rbacRole = '',
  unitId = null,
  unitName = '',
  ipAddress = '',
  userAgent = '',
  note = ''
}) {
  if (!storage || typeof storage.enqueueNotification !== 'function') return false;
  const policy = loadLoginEmailAlertPolicy(storage);
  if (!policy.enabled) return false;

  const isLockout = eventType === 'LOGIN_LOCKOUT';
  if (isLockout && !policy.notify_on_lockout) return false;
  if (!isLockout && !policy.notify_on_success) return false;

  const recipients = resolveEffectiveRecipients(policy);
  if (recipients.length === 0) return false;

  const uLower = String(username || '').trim().toLowerCase();
  const sLower = String(staffId || '').trim().toLowerCase();
  if (!isLockout && Array.isArray(policy.skip_usernames) && policy.skip_usernames.length > 0) {
    if ((uLower && policy.skip_usernames.includes(uLower)) || (sLower && policy.skip_usernames.includes(sLower))) {
      return false;
    }
  }

  const roleUpper = String(rbacRole || '').trim().toUpperCase();
  if (!isLockout && Array.isArray(policy.notify_roles) && policy.notify_roles.length > 0) {
    if (!roleUpper || !policy.notify_roles.includes(roleUpper)) {
      return false;
    }
  }

  // Cooldown กันสแปมสำหรับ LOGIN_SUCCESS เท่านั้น (ไม่หน่วง LOGIN_LOCKOUT เพื่อความปลอดภัย)
  if (!isLockout && policy.cooldown_seconds > 0) {
    const key = `${uLower || sLower || 'anon'}|${sourceChannel}|${ipAddress || ''}`;
    const lastMs = cooldownCache.get(key) || 0;
    const nowMs = Date.now();
    if (nowMs - lastMs < policy.cooldown_seconds * 1000) {
      return false;
    }
    cooldownCache.set(key, nowMs);
  }

  const outboxEventType = isLockout ? 'USER_LOCKOUT_ALERT' : 'USER_LOGIN_ALERT';
  Promise.resolve()
    .then(() => deliverAndRecordAlert({
      storage,
      config,
      eventType,
      outboxEventType,
      recipients,
      sourceChannel,
      username,
      displayName,
      staffId,
      rbacRole: roleUpper,
      unitId,
      unitName,
      ipAddress,
      userAgent,
      note
    }))
    .catch((err) => {
      console.error('[LoginEmailAlert] async dispatch error:', err?.message || err);
    });

  return true;
}

async function sendTestLoginAlertEmail({ storage, config, actorName = 'SUPER_ADMIN', username = '', ipAddress = '', userAgent = '', recipientsOverride = null }) {
  const policy = loadLoginEmailAlertPolicy(storage);
  let recipients = [];
  if (recipientsOverride && (Array.isArray(recipientsOverride) ? recipientsOverride.length > 0 : String(recipientsOverride).trim())) {
    const rawArr = Array.isArray(recipientsOverride)
      ? recipientsOverride
      : String(recipientsOverride).split(/[,;\n\r]+/);
    const clean = [...new Set(rawArr.map(x => String(x || '').trim().toLowerCase()).filter(Boolean))];
    const bad = clean.filter(e => !isValidEmailAddress(e));
    if (bad.length > 0) {
      return { ok: false, statusCode: 400, code: 'INVALID_EMAIL_FORMAT', message: `รูปแบบอีเมลไม่ถูกต้อง: ${bad.join(', ')}` };
    }
    recipients = clean.slice(0, 10);
  } else {
    recipients = resolveEffectiveRecipients(policy);
  }

  if (recipients.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'NO_RECIPIENTS',
      message: 'กรุณาระบุอีเมลผู้รับอย่างน้อย 1 อีเมลก่อนส่งทดสอบ'
    };
  }

  const result = await deliverAndRecordAlert({
    storage,
    config,
    eventType: 'LOGIN_ALERT_TEST',
    outboxEventType: 'USER_LOGIN_ALERT_TEST',
    recipients,
    sourceChannel: 'ADMIN_PANEL_TEST',
    username: username || 'super_admin',
    displayName: actorName || 'SUPER_ADMIN',
    staffId: '',
    rbacRole: 'SUPER_ADMIN',
    unitId: null,
    unitName: 'ระบบแจ้งเตือนความปลอดภัยกลาง',
    ipAddress: ipAddress || '-',
    userAgent: userAgent || '-',
    note: 'ส่งอีเมลทดสอบจากหน้า Admin Panel (Settings)'
  });

  if (!result.ok) {
    return {
      ok: false,
      statusCode: 502,
      code: 'EMAIL_SEND_FAILED',
      message: result.error || 'ส่งอีเมลทดสอบไม่สำเร็จ',
      provider: result.provider,
      notification_id: result.notification_id
    };
  }
  return {
    ok: true,
    provider: result.provider,
    messageId: result.messageId || '',
    recipients,
    notification_id: result.notification_id
  };
}

function getRecentLoginAlerts(storage, limit = 20) {
  if (!storage || typeof storage.getNotificationOutbox !== 'function') return [];
  return storage.getNotificationOutbox({ limit: Math.max(1, Math.min(100, Number(limit) || 20)) * 3 })
    .filter(n => n.channel === 'EMAIL')
    .slice(0, limit)
    .map(n => ({
      notification_id: n.notification_id,
      event_type: n.event_type,
      status: n.status,
      title: n.title,
      last_error: n.last_error || '',
      created_at: n.created_at,
      sent_at: n.sent_at || null,
      payload: {
        recipients: n.payload?.recipients || [],
        username: n.payload?.username || '',
        display_name: n.payload?.display_name || '',
        rbac_role: n.payload?.rbac_role || '',
        unit_name: n.payload?.unit_name || '',
        source_channel: n.payload?.source_channel || '',
        ip_address: n.payload?.ip_address || '',
        occurred_at_thai: n.payload?.occurred_at_thai || ''
      }
    }));
}

function _clearCooldownCacheForTests() {
  cooldownCache.clear();
}

module.exports = {
  getEmailProviderStatus,
  validateSafeWebhookUrl,
  dispatchLoginSecurityAlert,
  sendTestLoginAlertEmail,
  getRecentLoginAlerts,
  _clearCooldownCacheForTests
};
