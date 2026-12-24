// Talks to the shop database and builds PromptPay codes. The key below is public by design; the database rules decide what it may do.
const URL_ = 'https://gwoomcisjlqgthdugmjz.supabase.co', KEY = 'sb_publishable_4qQVT7jbkr18CjCxS8d_Iw_JlfduLVb';

export const $ = id => document.getElementById(id);
export const baht = n => '฿' + n.toLocaleString('th-TH');
export const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
export const ICONS = {cola: 'กระป๋อง', ramen: 'ถ้วย', power: 'แบตสำรอง', shades: 'แว่น', chip: 'ชิป'};
export const icon = id => ICONS[id] ? `<svg aria-hidden="true"><use href="icons.svg#${id}"/></svg>` : '';

const MESSAGES = {
  shop_closed: 'ร้านปิดรับออเดอร์อยู่ ลองใหม่ภายหลัง',
  out_of_stock: 'สินค้าเหลือไม่พอ ลดจำนวนหรือเลือกช่องอื่น',
  too_many_orders: 'มีออเดอร์ที่ยังไม่จ่ายหลายรายการ ยกเลิกรายการเดิมหรือรอ 15 นาที',
  order_not_open: 'สถานะออเดอร์เปลี่ยนไปแล้ว รีเฟรชหน้านี้',
  duplicate_slip: 'สลิปนี้ถูกใช้กับออเดอร์อื่นแล้ว เลือกสลิปของรายการนี้',
  slip_missing: 'อัปโหลดสลิปไม่สำเร็จ ลองส่งอีกครั้ง',
  not_owner: 'บัญชีนี้ไม่ใช่เจ้าของร้าน',
  invalid_credentials: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
  AccessDenied: 'ส่งสลิปของออเดอร์นี้ครบ 3 ครั้งแล้ว ติดต่อเจ้าของร้าน',
  EntityTooLarge: 'รูปใหญ่เกิน 5 MB เลือกรูปที่เล็กลง',
};

/* ---------- Requests; the owner's session lives in this tab only ---------- */
let session = JSON.parse(globalThis.sessionStorage?.getItem('vendhub-owner') ?? 'null');
function keep(next) {
  session = next;
  if (next) sessionStorage.setItem('vendhub-owner', JSON.stringify(next)); else sessionStorage.removeItem('vendhub-owner');
}
async function call(path, {method = 'GET', body, headers = {}, raw = false, asOwner = false, retry = true} = {}) {
  let res;
  try {
    res = await fetch(URL_ + path, {method, headers: {apikey: KEY, ...(asOwner && session && {Authorization: `Bearer ${session.access_token}`}),
      ...(body && !(body instanceof Blob) && {'Content-Type': 'application/json'}), ...headers}, body: body && !(body instanceof Blob) ? JSON.stringify(body) : body});
  } catch { throw new Error('เชื่อมต่อร้านไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่'); }
  if (res.ok) return raw ? res.blob() : res.status === 204 ? null : res.json().catch(() => null);
  const err = await res.json().catch(() => ({}));
  if (asOwner && session && retry && (res.status === 401 || err.error === 'Unauthorized' || /jwt|exp/i.test(err.message ?? ''))) {
    const old = session;
    session = null;
    try { keep(await call('/auth/v1/token?grant_type=refresh_token', {method: 'POST', body: {refresh_token: old.refresh_token}, retry: false})); }
    catch { keep(null); throw Object.assign(new Error('หมดเวลาเข้าสู่ระบบ เข้าใหม่อีกครั้ง'), {signedOut: true}); }
    return call(path, {method, body, headers, raw, asOwner, retry: false});
  }
  throw new Error(MESSAGES[err.message] ?? MESSAGES[err.error_code] ?? MESSAGES[err.code] ?? `ทำรายการไม่สำเร็จ (${res.status}) ลองอีกครั้ง`);
}
const rpc = (name, body, asOwner = false) => call(`/rest/v1/rpc/${name}`, {method: 'POST', body, asOwner});

/* ---------- Customer ---------- */
export const getSlots = () => call('/rest/v1/slots?select=*&order=slot_id');
export const getShop = async () => (await call('/rest/v1/shop?select=open,promptpay'))[0];
export const createOrder = (slot, qty) => rpc('create_order', {p_slot: slot, p_qty: qty});
export const getOrder = id => rpc('get_order', {p_id: id});
export const cancelOrder = id => rpc('cancel_order', {p_id: id});
export async function sendSlip(id, file) {
  const path = `${id}/${crypto.randomUUID()}`;
  await call(`/storage/v1/object/slips/${path}`, {method: 'POST', body: file, headers: {'Content-Type': file.type}});
  return rpc('submit_slip', {p_id: id, p_path: path});
}

/* ---------- Owner ---------- */
export const owner = {
  signedIn: () => !!session,
  async signIn(email, password) { keep(await call('/auth/v1/token?grant_type=password', {method: 'POST', body: {email, password}, retry: false})); },
  signOut: () => keep(null),
  orders: () => call('/rest/v1/orders?select=*&status=in.(awaiting_review,paid,collected,rejected)&order=slip_at.desc&limit=500', {asOwner: true}),
  slip: path => call(`/storage/v1/object/authenticated/slips/${path}`, {raw: true, asOwner: true}),
  review: (id, approve, note) => rpc('review_order', {p_id: id, p_approve: approve, p_note: note}, true),
  collected: id => rpc('mark_collected', {p_id: id}, true),
  // an update that matches no row means the rules refused it
  async save(table, filter, body) {
    const rows = await call(`/rest/v1/${table}?${filter}`, {method: 'PATCH', body, asOwner: true, headers: {Prefer: 'return=representation'}});
    if (!rows?.length) throw new Error(MESSAGES.not_owner);
    return rows[0];
  },
};

/* ---------- PromptPay (EMV merchant-presented QR) ---------- */
export function crc16(text) {
  let crc = 0xffff;
  for (const c of text) {
    crc ^= c.charCodeAt(0) << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? crc << 1 ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
const field = (id, value) => id + String(value.length).padStart(2, '0') + value;
export function promptpay(phone, amount) {
  if (!/^0\d{9}$/.test(phone) || !(amount > 0)) throw new Error('bad PromptPay input');
  const body = field('00', '01') + field('01', '12') + field('29', field('00', 'A000000677010111') + field('01', '0066' + phone.slice(1)))
    + field('53', '764') + field('54', amount.toFixed(2)) + field('58', 'TH') + '6304';
  return body + crc16(body);
}
