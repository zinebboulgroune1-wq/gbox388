'use strict';
// On every new order:
//   1) the store team gets an email: the main admin, every active assistant who can see orders,
//      and any extra addresses in NOTIFY_EMAIL;
//   2) the customer gets an invoice, if they typed an email at checkout.
// Two ways to send, checked in this order:
//   RESEND_API_KEY  -> Resend's HTTPS API (works on Railway, which blocks SMTP ports)
//   SMTP_HOST ...   -> any SMTP server, e.g. Gmail with an App password (fine on a VPS)
// Without either, nothing is sent and the store works as normal.
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const db = require('./db');

const env = process.env;
const extra = String(env.NOTIFY_EMAIL || '').split(',').map(s => s.trim()).filter(Boolean);
const siteUrl = String(env.SITE_URL || '').replace(/\/+$/, '');
const RESEND_KEY = String(env.RESEND_API_KEY || '').trim();
const RESEND_URL = env.RESEND_API_URL || 'https://api.resend.com/emails';
const siteHost = String(env.SITE_URL || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
const FROM = env.MAIL_FROM || (RESEND_KEY ? 'giftbox377 <orders@gbox377.com>' : env.SMTP_USER);
const list = v => [].concat(v || []).flatMap(x => String(x).split(',')).map(x => x.trim()).filter(Boolean);

let transport = null;
if (RESEND_KEY) {
  transport = {
    async sendMail(m) {
      const body = { from: m.from, to: list(m.to), subject: m.subject, html: m.html, text: m.text };
      if (m.bcc) body.bcc = list(m.bcc);
      if (m.replyTo) body.reply_to = m.replyTo;
      if (m.attachments && m.attachments.length) body.attachments = m.attachments.map(a => ({ filename: a.filename, content: a.content.toString('base64'), content_type: a.contentType, content_id: a.cid }));
      const r = await fetch(RESEND_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) {
        const t = (await r.text()).slice(0, 300);
        const hint = /domain/i.test(t) && /verif/i.test(t) ? ' -> verify your domain in Resend (Domains), or set MAIL_FROM=giftbox377 <onboarding@resend.dev> to test'
          : /own email|testing emails/i.test(t) ? ' -> until your domain is verified, Resend only sends to your own Resend account email'
          : r.status === 401 || r.status === 403 && /key/i.test(t) ? ' -> check RESEND_API_KEY in Railway Variables' : '';
        throw new Error(`Resend ${r.status}: ${t}${hint}`);
      }
      return r.json();
    },
  };
  console.log(`Order emails: sending through Resend as ${FROM}.`);
  if (!/@/.test(FROM)) console.log('MAIL_FROM looks wrong. Example: giftbox377 <orders@gbox377.com>');
} else if (env.SMTP_HOST) {
  const port = parseInt(env.SMTP_PORT, 10) || 465;
  transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS || '' } : undefined,
  });
  console.log(`Order emails: sending through ${env.SMTP_HOST}.`);
} else {
  console.log('Order emails are off: set RESEND_API_KEY (or SMTP_HOST, SMTP_USER and SMTP_PASS) to turn them on.');
}

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n, cur) => `${(+n || 0).toFixed(2)} ${cur || 'JOD'}`;
const moneyBase = (n, cur) => money(n, cur);
const CITY_AR = { Amman: 'عمّان', Zarqa: 'الزرقاء', Irbid: 'إربد', Aqaba: 'العقبة', Salt: 'السلط', Madaba: 'مادبا', Jerash: 'جرش', Ajloun: 'عجلون', Karak: 'الكرك', Mafraq: 'المفرق', "Ma'an": 'معان', Tafilah: 'الطفيلة' };
const city = c => CITY_AR[c] || c;
const PAY = { cod: 'الدفع عند الاستلام · Cash on delivery', cliq: 'كليك · CliQ (راجع الإيصال في لوحة التحكم)', card: 'بطاقة · Card' };
const timeAmman = ts => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Amman', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts));

// ---------- shared email layout (logo header, product photos) ----------
// Images in emails must be real links (Gmail and others block embedded data images),
// so the logo and product photos are loaded from the store itself (SITE_URL).
const ASSET_OK = id => /^[A-Za-z0-9_-]{6,80}$/.test(String(id || ''));
const IMG_BASE = siteUrl || 'https://inline.invalid';
const photoUrl = id => (ASSET_OK(id) ? `${IMG_BASE}/_blob/${id}` : '');
const C = { ink: '#17141d', muted: '#7a7280', line: '#efe9ee', rose: '#ae2a4f', pink: '#f48fb6', soft: '#fbf3f6', bg: '#f4f1f4', dark: '#0d0b0f' };

function shell({ dir, lang, preheader, inner, foot }) {
  const logo = true
    ? `<img src="${esc(IMG_BASE)}/email-logo.png" width="270" alt="giftbox377" style="display:block;margin:0 auto;width:270px;max-width:80%;height:auto;border:0">`
    : `<div style="font-family:Georgia,serif;font-size:30px;color:#f3c3ad">giftbox377</div>`;
  return `<!doctype html><html dir="${dir}" lang="${lang}" translate="no" class="notranslate"><head><meta charset="utf-8"><meta name="google" content="notranslate"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"></head>
<body style="margin:0;padding:0;background:${C.bg};font-family:Tahoma,'Segoe UI',Arial,sans-serif;color:${C.ink};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:24px 12px">
 <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;border-collapse:separate">
  <tr><td style="background:#000000;border-radius:20px 20px 0 0;padding:22px 20px 18px;text-align:center">
    ${logo}
  </td></tr>
  <tr><td style="height:4px;line-height:4px;font-size:0;background:linear-gradient(90deg,#e8a88e,${C.pink},#e8a88e);background-color:${C.pink}">&nbsp;</td></tr>
  <tr><td style="background:#ffffff;border-radius:0 0 20px 20px;padding:26px 22px 24px">${inner}</td></tr>
  <tr><td style="padding:16px 10px 0;text-align:center;color:${C.muted};font-size:12px;line-height:1.7">${foot}</td></tr>
 </table>
</td></tr></table></body></html>`;
}

// one product row: photo, name and details, amount
function itemRows(items, { name, details, amount, end }) {
  return (items || []).map(it => {
    const src = photoUrl(it.image);
    const pic = src
      ? `<img src="${esc(src)}" width="96" height="96" alt="" style="display:block;width:96px;height:96px;border-radius:14px;border:1px solid ${C.line};object-fit:cover;background:${C.soft}">`
      : `<div style="width:96px;height:96px;border-radius:14px;background:${esc(it.hex || '#e9dfe5')};text-align:center;line-height:96px;font-size:36px">🎁</div>`;
    return `<tr>
      <td width="96" style="padding:12px 0;vertical-align:top;border-bottom:1px solid ${C.line}">${pic}</td>
      <td style="padding:12px 14px;vertical-align:top;border-bottom:1px solid ${C.line}">
        <div style="font-weight:bold;font-size:15px;line-height:1.4">${esc(name(it))}</div>
        <div style="color:${C.muted};font-size:13px;margin-top:3px;line-height:1.5">${esc(details(it))}</div>
      </td>
      <td style="padding:12px 0;vertical-align:top;text-align:${end};white-space:nowrap;font-weight:bold;font-size:14px;border-bottom:1px solid ${C.line}" dir="ltr">${amount(it)}</td>
    </tr>`;
  }).join('');
}

const sumRow = (k, v, end, big) => `<tr><td style="padding:${big ? '12px 0 0' : '5px 0'};color:${big ? C.ink : C.muted};font-size:${big ? 18 : 14}px;${big ? 'font-weight:bold' : ''}">${k}</td><td style="padding:${big ? '12px 0 0' : '5px 0'};text-align:${end};font-size:${big ? 18 : 14}px;${big ? `font-weight:bold;color:${C.rose}` : ''}" dir="ltr">${v}</td></tr>`;
const pill = t => `<span dir="ltr" style="display:inline-block;background:${C.soft};color:${C.rose};border:1px solid #f3d3df;border-radius:999px;padding:6px 14px;font-family:'Courier New',monospace;font-weight:bold;font-size:15px">${esc(t)}</span>`;
const button = (href, label, bg) => `<a href="${esc(href)}" style="display:inline-block;background:${bg};color:#ffffff;text-decoration:none;padding:13px 26px;border-radius:999px;font-weight:bold;font-size:15px">${label}</a>`;
const phoneLtr = p => `<span dir="ltr" style="unicode-bidi:isolate;direction:ltr;white-space:nowrap">&#8206;${esc(p)}&#8206;</span>`;

function orderEmail(o) {
  const cur = o.currency || 'JOD';
  const wa = 'https://wa.me/' + String(o.phone || '').replace(/\D/g, '');
  const kv = (k, v) => `<tr><td style="padding:6px 0;color:${C.muted};font-size:13px;width:92px;vertical-align:top">${k}</td><td style="padding:6px 0;font-size:14px;line-height:1.6">${v}</td></tr>`;
  const rows = itemRows(o.items, {
    name: it => it.nameAr || it.name,
    details: it => [it.name, it.colorAr || it.color, it.size && it.size !== 'One size' ? 'مقاس ' + it.size : '', `${it.qty} × ${money(it.price, cur)}`].filter(Boolean).join(' · '),
    amount: it => money(it.price * it.qty, cur), end: 'left',
  });
  const inner = `
    <div style="text-align:center">
      <div style="font-size:24px;font-weight:bold">🛍️ طلب جديد</div>
      <div style="margin-top:10px">${pill(o.id)}</div>
      <div style="color:${C.muted};font-size:13px;margin-top:8px" dir="ltr">${esc(timeAmman(o.at))}</div>
      <div style="font-size:26px;font-weight:bold;color:${C.rose};margin-top:6px" dir="ltr">${money(o.total, cur)}</div>
    </div>
    <div style="background:${C.soft};border-radius:16px;padding:14px 16px;margin-top:20px">
      <div style="font-weight:bold;font-size:15px;margin-bottom:4px">👤 الزبون</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${kv('الاسم', esc(o.name))}
        ${kv('الموبايل', `<a href="tel:${esc(String(o.phone).replace(/\s/g, ''))}" style="color:${C.ink}">${phoneLtr(o.phone)}</a> &nbsp;·&nbsp; <a href="${wa}" style="color:#1fa855;font-weight:bold">واتساب</a>`)}
        ${kv('العنوان', `${esc(o.address)}<br>${esc(o.district)}، ${esc(city(o.city))}`)}
        ${o.deliveryNotes ? kv('ملاحظات', esc(o.deliveryNotes)) : ''}
        ${o.email ? kv('الإيميل', `<a href="mailto:${esc(o.email)}" dir="ltr" style="color:${C.rose}">${esc(o.email)}</a><div style="color:${C.muted};font-size:12px">أُرسلت له الفاتورة</div>`) : ''}
        ${kv('الدفع', esc(PAY[o.payment] || o.payment))}
      </table>
    </div>
    <div style="font-weight:bold;font-size:15px;margin:22px 0 2px">📦 المنتجات</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px">
      ${sumRow('المجموع', money(o.subtotal, cur), 'left')}
      ${o.discount ? sumRow(`خصم ${esc(o.promo)}`, '−' + money(o.discount, cur), 'left') : ''}
      ${sumRow(`التوصيل (${esc(city(o.city))})`, o.ship ? money(o.ship, cur) : 'مجاني', 'left')}
      ${o.wrap ? sumRow('كرت الهدايا', money(o.wrap, cur), 'left') : ''}
      ${sumRow('الإجمالي', money(o.total, cur), 'left', true)}
    </table>
    ${o.wrap && o.note ? `<div style="background:${C.soft};border-right:4px solid ${C.pink};border-radius:12px;padding:12px 14px;font-size:14px;margin-top:16px;line-height:1.6">💌 <b>نص كرت الهدايا:</b> ${esc(o.note)}</div>` : ''}
    ${siteUrl ? `<div style="text-align:center;margin-top:24px">${button(siteUrl + '/#admin', 'افتح لوحة التحكم', C.rose)}</div>` : ''}`;
  const html = shell({ dir: 'rtl', lang: 'ar', preheader: `طلب جديد ${o.id} · ${money(o.total, cur)} · ${o.name}`, inner,
    foot: 'وصلك هذا الإيميل لأنك من فريق giftbox377 (المدير، أو مساعد له صلاحية الطلبات).' });
  const text = [
    `طلب جديد ${o.id} · New order`, `${timeAmman(o.at)} · ${money(o.total, cur)}`, '',
    `الاسم: ${o.name}`, `الموبايل: ${o.phone}`, `العنوان: ${o.address}، ${o.district}، ${city(o.city)}`,
    o.deliveryNotes ? `ملاحظات: ${o.deliveryNotes}` : '', o.email ? `الإيميل: ${o.email}` : '', `الدفع: ${PAY[o.payment] || o.payment}`, '',
    ...(o.items || []).map(it => `- ${it.qty} × ${it.name} (${it.color}${it.size && it.size !== 'One size' ? ', ' + it.size : ''}) = ${money(it.price * it.qty, cur)}`), '',
    `الإجمالي: ${money(o.total, cur)}`, siteUrl ? `لوحة التحكم: ${siteUrl}/#admin` : '',
  ].filter(x => x !== '').join('\n');
  return { subject: `🛍️ طلب جديد ${o.id} · ${money(o.total, cur)} · ${o.name}`, html, text };
}

// ---------- customer invoice ----------
const SHOP = { wa: '962790179582', waShow: '079 017 9582', mail: 'gbox41409@gmail.com', ig: '', tg: 'https://t.me/giftbox365', web: 'gbox377.com' };
async function refreshShop() {}
const T = {
  ar: {
    dir: 'rtl', subject: (o, m) => `فاتورة طلبك ${o.id} · giftbox377`, inv: 'فاتورة', hi: n => `شكراً لك ${n}!`,
    got: 'وصلنا طلبك وبدأنا تجهيزه. هذه فاتورتك وتفاصيل الطلب.', no: 'رقم الطلب', date: 'التاريخ', item: 'المنتج', qty: 'الكمية', amt: 'المبلغ',
    sub: 'المجموع', disc: c => `خصم ${c}`, ship: 'التوصيل', free: 'مجاني', wrap: 'كرت الهدايا', total: 'الإجمالي', pay: 'طريقة الدفع',
    payN: { cod: 'الدفع عند الاستلام', cliq: 'كليك (CliQ)', card: 'بطاقة' }, cliqNote: 'سنؤكد طلبك بعد مراجعة إيصال كليك.',
    to: 'التوصيل إلى', when: 'موعد التوصيل', whenV: 'من 1 إلى 5 أيام عمل', inspect: 'يوجد معاينة عند الاستلام.', card: 'نص كرت الهدايا',
    track: 'تتبع طلبي عبر واتساب', help: 'للاستفسار تواصل معنا على مدار الساعة، 7 أيام في الأسبوع:', size: 'المقاس', color: 'اللون',
    waMsg: id => `مرحباً، أريد متابعة طلبي رقم ${id}`, city: c => CITY_AR[c] || c, name: it => it.nameAr || it.name, col: it => it.colorAr || it.color,
  },
  en: {
    dir: 'ltr', subject: o => `Your giftbox377 invoice ${o.id}`, inv: 'Invoice', hi: n => `Thank you, ${n}!`,
    got: "We've received your order and started preparing it. Here is your invoice and order summary.", no: 'Order number', date: 'Date', item: 'Item', qty: 'Qty', amt: 'Amount',
    sub: 'Subtotal', disc: c => `Discount ${c}`, ship: 'Delivery', free: 'Free', wrap: 'Gift card', total: 'Total', pay: 'Payment',
    payN: { cod: 'Cash on delivery', cliq: 'CliQ', card: 'Card' }, cliqNote: "We'll confirm your order once we've checked your CliQ receipt.",
    to: 'Delivering to', when: 'Delivery', whenV: '1 to 5 business days', inspect: 'You can inspect your order on delivery.', card: 'Gift card message',
    track: 'Track my order on WhatsApp', help: 'Questions? We are here 24/7:', size: 'Size', color: 'Colour',
    waMsg: id => `Hello, I'd like to follow up on my order ${id}`, city: c => c, name: it => it.name, col: it => it.color,
  },
};

function invoiceEmail(o) {
  const L = T[o.lang === 'ar' ? 'ar' : 'en'], cur = o.currency || 'JOD', rtl = L.dir === 'rtl';
  const money = (n, c) => moneyBase(n, c, !rtl);
  const end = rtl ? 'left' : 'right', start = rtl ? 'right' : 'left';
  const first = String(o.name || '').split(' ')[0];
  const waTrack = `https://wa.me/${SHOP.wa}?text=${encodeURIComponent(L.waMsg(o.id))}`;
  const detail = it => [it.color && it.color !== 'Default' ? `${L.color}: ${L.col(it)}` : '', it.size && it.size !== 'One size' ? `${L.size}: ${it.size}` : ''].filter(Boolean).join(' · ');
  const rows = itemRows(o.items, {
    name: it => L.name(it),
    details: it => [detail(it), `${it.qty} × ${money(it.price, cur)}`].filter(Boolean).join(' · '),
    amount: it => money(it.price * it.qty, cur), end,
  });
  const igHandle = (SHOP.ig.match(/instagram\.com\/([^/?#]+)/) || [])[1] || '';
  const infoCell = (icon, title, body) => `<td width="50%" style="padding:14px 16px;vertical-align:top;background:${C.soft};border-radius:16px">
      <div style="font-size:12px;color:${C.muted}">${icon} ${title}</div><div style="margin-top:4px;font-size:14px;line-height:1.6">${body}</div></td>`;
  const inner = `
    <div style="text-align:center">
      <div style="font-size:24px;font-weight:bold">${esc(L.hi(first))} 💗</div>
      <p style="margin:8px 0 0;color:${C.muted};font-size:14px;line-height:1.7">${L.got}</p>
      <div style="margin-top:14px;font-size:12px;color:${C.muted}">${L.no}</div>
      <div style="margin-top:6px">${pill(o.id)}</div>
      <div style="color:${C.muted};font-size:12px;margin-top:8px">${L.date}: <span dir="ltr">${esc(timeAmman(o.at))}</span></div>
    </div>
    <div style="font-weight:bold;font-size:15px;margin:24px 0 2px;text-align:${start}">🛍️ ${rtl ? 'منتجاتك' : 'Your items'}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px">
      ${sumRow(L.sub, money(o.subtotal, cur), end)}
      ${o.discount ? sumRow(esc(L.disc(o.promo)), '−' + money(o.discount, cur), end) : ''}
      ${sumRow(L.ship, o.ship ? money(o.ship, cur) : L.free, end)}
      ${o.wrap ? sumRow(L.wrap, money(o.wrap, cur), end) : ''}
      ${sumRow(L.total, money(o.total, cur), end, true)}
    </table>
    ${o.wrap && o.note ? `<div style="background:${C.soft};border-${start}:4px solid ${C.pink};border-radius:12px;padding:12px 14px;font-size:14px;margin-top:16px;line-height:1.6">💌 <b>${L.card}:</b> ${esc(o.note)}</div>` : ''}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;border-collapse:separate;border-spacing:8px 0"><tr>
      ${infoCell('💳', L.pay, `${esc(L.payN[o.payment] || o.payment)}${o.payment === 'cliq' ? `<div style="color:#8a6d1a;font-size:12px;margin-top:4px">${L.cliqNote}</div>` : ''}
        <div style="font-size:12px;color:${C.muted};margin-top:10px">🚚 ${L.when}</div><div>${L.whenV}</div><div style="color:#2f7d4f;font-size:12px;margin-top:2px">✓ ${L.inspect}</div>`)}
      ${infoCell('📍', L.to, `${esc(o.name)}<br>${phoneLtr(o.phone)}<br>${esc(o.address)}<br>${esc(o.district)}${rtl ? '، ' : ', '}${esc(L.city(o.city))}`)}
    </tr></table>
    ${SHOP.wa ? `<div style="text-align:center;margin-top:24px">${button(waTrack, L.track, '#1fa855')}</div>` : ''}`;
  const foot = `${L.help}<br>${[SHOP.wa && `<a href="https://wa.me/${SHOP.wa}" style="color:${C.rose};text-decoration:none" dir="ltr">WhatsApp ${esc(SHOP.waShow)}</a>`,
      SHOP.ig && `<a href="${esc(SHOP.ig)}" style="color:${C.rose};text-decoration:none" dir="ltr">Instagram @${esc(igHandle)}</a>`,
      SHOP.tg && `<a href="${esc(SHOP.tg)}" style="color:${C.rose};text-decoration:none" dir="ltr">Telegram</a>`,
      SHOP.mail && `<a href="mailto:${esc(SHOP.mail)}" style="color:${C.rose};text-decoration:none">${esc(SHOP.mail)}</a>`,
      SHOP.web && `<a href="https://${esc(SHOP.web)}" style="color:${C.rose};text-decoration:none">${esc(SHOP.web)}</a>`].filter(Boolean).join(' &nbsp;·&nbsp; ')}`;
  const html = shell({ dir: L.dir, lang: rtl ? 'ar' : 'en', preheader: `${L.inv} ${o.id} · ${money(o.total, cur)}`, inner, foot });
  const text = [
    `giftbox377 · ${L.inv} ${o.id}`, `${L.date}: ${timeAmman(o.at)}`, '', L.hi(first), L.got, '',
    ...(o.items || []).map(it => `- ${it.qty} × ${L.name(it)}${detail(it) ? ` (${detail(it)})` : ''} = ${money(it.price * it.qty, cur)}`), '',
    `${L.sub}: ${money(o.subtotal, cur)}`, o.discount ? `${L.disc(o.promo)}: -${money(o.discount, cur)}` : '',
    `${L.ship}: ${o.ship ? money(o.ship, cur) : L.free}`, o.wrap ? `${L.wrap}: ${money(o.wrap, cur)}` : '',
    `${L.total}: ${money(o.total, cur)}`, '',
    `${L.pay}: ${L.payN[o.payment] || o.payment}`, `${L.when}: ${L.whenV}`, L.inspect,
    `${L.to}: ${o.name}, ${o.phone}, ${o.address}, ${o.district}, ${L.city(o.city)}`, '',
    SHOP.wa ? `${L.track}: ${waTrack}` : '', `${L.help} ${[SHOP.waShow && 'WhatsApp ' + SHOP.waShow, SHOP.ig, SHOP.mail, SHOP.web].filter(Boolean).join(' · ')}`,
  ].filter(x => x !== '').join('\n');
  return { subject: L.subject(o), html, text };
}

// Main admin + active assistants with access to orders + NOTIFY_EMAIL, without duplicates.
async function teamRecipients() {
  const out = new Map();
  const add = e => { e = String(e || '').trim(); if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) out.set(e.toLowerCase(), e); };
  extra.forEach(add);
  try {
    (await db.pool.query("SELECT email FROM credentials WHERE role = 'owner'")).rows.forEach(r => add(r.email));
    for (const d of await db.listDocs('staff')) {
      const s = d.data || {};
      if (s.active !== false && s.role !== 'owner' && ['view', 'edit'].includes((s.perms || {}).orders)) add(s.email || d.id);
    }
  } catch (e) { console.error('Could not read the team list for order emails:', e.message); }
  return [...out.values()];
}

// Images are put inside the email itself (inline "cid:" attachments) instead of being loaded
// from the website, so Gmail, Outlook and phone apps always show the logo and product photos.
const LOGO_FILE = path.join(__dirname, '..', 'public', 'email-logo.png');
let logoBytes = null;
try { logoBytes = require('./email-logo'); } catch (e) { try { logoBytes = fs.readFileSync(LOGO_FILE); } catch (e2) { console.error('The email logo is missing:', e2.message); } }
const MAX_PHOTO = 5 * 1024 * 1024, MAX_TOTAL = 15 * 1024 * 1024;
// Photos taken on a phone are often several MB: shrink them to a small JPEG for the email.
let sharp = null;
try { sharp = require('sharp'); } catch (e) { console.log('Email photos are sent at full size (the sharp image library is not available).'); }
const thumbs = new Map();
async function emailPhoto(id, bytes, mime) {
  if (!sharp) return { bytes, mime };
  if (thumbs.has(id)) return thumbs.get(id);
  try {
    const out = { bytes: await sharp(bytes, { failOn: 'none' }).rotate().resize(480, 480, { fit: 'cover' }).sharpen({ sigma: 0.6 }).jpeg({ quality: 86, mozjpeg: true }).toBuffer(), mime: 'image/jpeg' };
    if (thumbs.size > 300) thumbs.clear();
    thumbs.set(id, out); return out;
  } catch (e) { console.error(`Could not shrink photo ${id} for the email:`, e.message); return { bytes, mime }; }
}
async function inlineImages(html) {
  const attachments = [], done = new Map(); let total = 0;
  const esc2 = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const base = esc2(esc(IMG_BASE));
  const re = new RegExp(`src="${base}/(email-logo\\.png|_blob/([A-Za-z0-9_-]{6,80}))"`, 'g');
  const found = [...new Set([...html.matchAll(re)].map(x => x[1]))];
  for (const key of found) {
    let bytes = null, mime = 'image/png';
    if (key === 'email-logo.png') bytes = logoBytes;
    else {
      try {
        const q = await db.pool.query('SELECT mime, data FROM assets WHERE id = $1', [key.slice(6)]);
        if (q.rows[0] && /^image\//.test(q.rows[0].mime)) ({ bytes, mime } = await emailPhoto(key.slice(6), q.rows[0].data, q.rows[0].mime));
      } catch (e) { console.error('Could not load a product photo for the email:', e.message); }
    }
    if (bytes && bytes.length <= MAX_PHOTO && total + bytes.length <= MAX_TOTAL) {
      const cid = key === 'email-logo.png' ? 'gb-logo' : 'gb-' + key.slice(6);
      const ext = (mime.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '');
      attachments.push({ filename: cid + '.' + ext, content: Buffer.from(bytes), contentType: mime, cid, contentDisposition: 'inline' });
      total += bytes.length; done.set(key, 'cid:' + cid);
    } else if (siteUrl) done.set(key, `${esc(siteUrl)}/${key}`);   // too big or missing: fall back to the website link
    else done.set(key, '');
  }
  html = html.replace(re, (all, key) => done.get(key) ? `src="${done.get(key)}"` : 'src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"');
  return { html, attachments };
}

async function send(to, m, extraOpts = {}) {
  const { html, attachments } = await inlineImages(m.html);
  await transport.sendMail({ from: FROM, to, subject: m.subject, text: m.text, html, attachments, ...extraOpts });
}

async function newOrder(o) {
  if (!transport) return;
  await refreshShop();
  const team = await teamRecipients();
  console.log(`New order ${o.id}: emailing ${team.length} team address(es)${o.email ? ' and the customer' : ''}.`);
  const jobs = [];
  // one email per team member: nobody sees the others' addresses, and one wrong address can't stop the rest
  const m = orderEmail(o);
  for (const to of team) {
    jobs.push(send(to, m, o.email ? { replyTo: o.email } : {})
      .then(() => console.log(`Team email for ${o.id} sent to ${to}.`))
      .catch(e => console.error(`Team email for ${o.id} to ${to} could not be sent:`, e.message)));
  }
  if (o.email) {
    jobs.push(send(o.email, invoiceEmail(o), { replyTo: env.REPLY_TO || SHOP.mail })
      .then(() => console.log(`Invoice for ${o.id} sent to the customer.`))
      .catch(e => console.error(`Invoice for ${o.id} could not be sent:`, e.message)));
  }
  await Promise.all(jobs);
}

async function sendInvoice(o) {
  if (!transport || !o || !o.email) return false;
  await refreshShop();
  try { await send(o.email, invoiceEmail(o), { replyTo: env.REPLY_TO || SHOP.mail }); return true; }
  catch (e) { console.error(`Invoice for ${o.id} could not be sent:`, e.message); return false; }
  finally { console.log(`Invoice for ${o.id} requested.`); }
}

module.exports = { newOrder, sendInvoice, orderEmail, invoiceEmail, teamRecipients, inlineImages };
