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
  slot_taken: 'ช่องนี้มีคนเช่าไปแล้ว เลือกช่องอื่น ถ้าโอนเงินแล้ว โทรหาเจ้าของตู้ที่เบอร์ PromptPay',
  rental_pending: 'คุณมีคำขอเช่าที่ยังไม่เสร็จ จ่ายหรือยกเลิกรายการนั้นก่อน',
  not_tenant: 'สัญญาเช่าช่องนี้หมดแล้ว รีเฟรชหน้านี้',
  slot_closed: 'เจ้าของตู้ปิดช่องนี้อยู่ ยังแก้สินค้าไม่ได้',
  stock_changed: 'มีลูกค้าซื้อระหว่างที่คุณแก้ ตรวจจำนวนล่าสุดแล้วบันทึกอีกครั้ง',
  bad_item: 'ใส่ชื่อ ราคา และจำนวนให้ครบ',
  bad_payout: 'ยอดจ่ายต้องไม่เกินยอดค้างจ่าย',
  user_already_exists: 'อีเมลนี้มีบัญชีแล้ว เข้าสู่ระบบแทน',
  weak_password: 'รหัสผ่านเดาง่ายเกินไป ใช้อย่างน้อย 8 ตัวอักษร',
  email_not_confirmed: 'บัญชีนี้ยังไม่ได้ยืนยันอีเมล ติดต่อเจ้าของตู้',
  email_address_not_authorized: 'ยังเปิดรับสมัครไม่ได้ ติดต่อเจ้าของตู้',
  over_email_send_rate_limit: 'ยังเปิดรับสมัครไม่ได้ ติดต่อเจ้าของตู้',
  invalid_credentials: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
  AccessDenied: 'ส่งสลิปของออเดอร์นี้ครบ 3 ครั้งแล้ว ติดต่อเจ้าของร้าน',
  EntityTooLarge: 'รูปใหญ่เกิน 5 MB เลือกรูปที่เล็กลง',
};

/* ---------- Requests; the owner's or tenant's session lives in this tab only ---------- */
let session = JSON.parse(globalThis.sessionStorage?.getItem('vendhub-owner') ?? 'null');
function keep(next) {
  session = next;
  if (next) sessionStorage.setItem('vendhub-owner', JSON.stringify(next)); else sessionStorage.removeItem('vendhub-owner');
}
async function call(path, {method = 'GET', body, headers = {}, raw = false, signed = false, retry = true} = {}) {
  let res;
  try {
    res = await fetch(URL_ + path, {method, headers: {apikey: KEY, ...(signed && session && {Authorization: `Bearer ${session.access_token}`}),
      ...(body && !(body instanceof Blob) && {'Content-Type': 'application/json'}), ...headers}, body: body && !(body instanceof Blob) ? JSON.stringify(body) : body});
  } catch { throw new Error('เชื่อมต่อร้านไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่'); }
  if (res.ok) return raw ? res.blob() : res.status === 204 ? null : res.json().catch(() => null);
  const err = await res.json().catch(() => ({}));
  if (signed && session && retry && (res.status === 401 || err.error === 'Unauthorized' || /jwt|exp/i.test(err.message ?? ''))) {
    const old = session;
    session = null;
    try { keep(await call('/auth/v1/token?grant_type=refresh_token', {method: 'POST', body: {refresh_token: old.refresh_token}, retry: false})); }
    catch { keep(null); throw Object.assign(new Error('หมดเวลาเข้าสู่ระบบ เข้าใหม่อีกครั้ง'), {signedOut: true}); }
    return call(path, {method, body, headers, raw, signed, retry: false});
  }
  throw new Error(MESSAGES[err.message] ?? MESSAGES[err.error_code] ?? MESSAGES[err.code] ?? `ทำรายการไม่สำเร็จ (${res.status}) ลองอีกครั้ง`);
}
const rpc = (name, body, signed = false) => call(`/rest/v1/rpc/${name}`, {method: 'POST', body, signed});

/* ---------- Customer ---------- */
export const getSlots = () => call('/rest/v1/slots?select=*&order=slot_id');
export const getShop = async () => (await call('/rest/v1/shop?select=open,promptpay,rent'))[0];
export const createOrder = (slot, qty) => rpc('create_order', {p_slot: slot, p_qty: qty});
export const getOrder = id => rpc('get_order', {p_id: id});
export const cancelOrder = id => rpc('cancel_order', {p_id: id});
export const sendSlip = (id, file) => uploadSlip(id, file, 'submit_slip', false);
async function uploadSlip(id, file, submit, signed) {
  const path = `${id}/${crypto.randomUUID()}`;
  await call(`/storage/v1/object/slips/${path}`, {method: 'POST', body: file, signed, headers: {'Content-Type': file.type}});
  return rpc(submit, {p_id: id, p_path: path}, signed);
}

/* ---------- Accounts ---------- */
export const account = {
  signedIn: () => !!session,
  async signIn(email, password) { keep(await call('/auth/v1/token?grant_type=password', {method: 'POST', body: {email, password}, retry: false})); },
  async signUp(email, password) {
    const made = await call('/auth/v1/signup', {method: 'POST', body: {email, password}, retry: false});
    if (!made?.access_token) throw new Error(MESSAGES.email_not_confirmed);
    keep(made);
  },
  signOut: () => keep(null),
};

/* ---------- Tenant ---------- */
export const tenant = {
  desk: () => rpc('my_desk', {}, true),
  rent: (slot, shopName, goods, phone) => rpc('request_rental', {p_slot: slot, p_shop_name: shopName, p_goods: goods, p_promptpay: phone}, true),
  cancel: id => rpc('cancel_rental', {p_id: id}, true),
  sendSlip: (id, file) => uploadSlip(id, file, 'submit_rental_slip', true),
  save: (slot, was, name, icon, price, stock) => rpc('save_my_slot', {p_slot: slot, p_was: was, p_name: name, p_icon: icon, p_price: price, p_stock: stock}, true),
};

/* ---------- Owner ---------- */
export const owner = {
  orders: () => call('/rest/v1/orders?select=*&status=in.(awaiting_review,paid,collected,rejected)&order=slip_at.desc&limit=500', {signed: true}),
  slip: path => call(`/storage/v1/object/authenticated/slips/${path}`, {raw: true, signed: true}),
  review: (id, approve, note) => rpc('review_order', {p_id: id, p_approve: approve, p_note: note}, true),
  rentals: () => call('/rest/v1/rentals?select=*&status=in.(awaiting_review,active,ended)&order=created_at.desc&limit=500', {signed: true}),
  reviewRental: (id, approve, note) => rpc('review_rental', {p_id: id, p_approve: approve, p_note: note}, true),
  balances: () => rpc('tenant_balances', {}, true),
  payout: (id, amount) => rpc('record_payout', {p_tenant: id, p_amount: amount}, true),
  sheetKey: () => rpc('new_sheet_key', {}, true),
  collected: id => rpc('mark_collected', {p_id: id}, true),
  // an update that matches no row means the rules refused it
  async save(table, filter, body) {
    const rows = await call(`/rest/v1/${table}?${filter}`, {method: 'PATCH', body, signed: true, headers: {Prefer: 'return=representation'}});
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

/* ---------- Page parts shared by the customer, tenant and owner pages ---------- */
export const phoneText = n => `${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6)}`;
export const when = t => t ? new Date(t).toLocaleString('th-TH', {dateStyle: 'short', timeStyle: 'short'}) : '';
export const options = (list, value) => Object.entries(list).map(([k, v]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${v}</option>`).join('');
// First press asks, second press does it; a browser dialog would show its own "ยกเลิก" button, which means the opposite
export function sure(button) {
  if (button.dataset.sure) return true;
  button.dataset.sure = 1;
  button.textContent = 'กดอีกครั้งเพื่อยกเลิก ถ้าโอนเงินแล้ว ให้ส่งสลิปแทน';
  return false;
}
export const slipForm = `<label class="drop"><input type="file" id="slip" accept="image/jpeg,image/png,image/webp"><span id="slipName">เลือกรูปสลิป</span></label>
  <p class="error" role="alert"></p>
  <button type="button" class="btn" data-do="slip" disabled>ส่งสลิป</button>
  <p class="fine">เจ้าของร้านเท่านั้นที่เห็นสลิป ใช้ตรวจการจ่ายเงินรายการนี้ รองรับ JPG, PNG, WebP ไม่เกิน 5 MB</p>`;
// QR, steps and slip upload; file is the name of the saved QR picture
export const payGuide = (amount, phone, file) => `<div class="pay"><div class="qr"><canvas id="qr" role="img" aria-label="QR PromptPay ยอด ${baht(amount)}"></canvas><p>พร้อมเพย์ ${phoneText(phone)}<br>${baht(amount)}</p><a class="btn" id="saveQr" download="${file}.png">บันทึก QR</a></div>
  <div class="guide"><ol class="steps"><li>สแกน QR ด้วยแอปธนาคาร ถ้าใช้มือถือเครื่องนี้ ให้บันทึก QR แล้วเปิดรูปในแอป</li><li>ตรวจยอดและชื่อผู้รับ แล้วโอน</li><li>ส่งรูปสลิปที่นี่</li></ol>${slipForm}</div></div>`;
// Checks the chosen picture, shows it, and returns it only if it can be sent
export function pickSlip(input, root) {
  const file = input.files[0], error = root.querySelector('.error');
  if (!file) return null;
  error.textContent = !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ? 'ไฟล์นี้ไม่ใช่รูป JPG, PNG หรือ WebP' : file.size > 5242880 ? MESSAGES.EntityTooLarge : '';
  const slip = error.textContent ? null : file, img = new Image();
  root.querySelector('[data-do=slip]').disabled = !slip;
  img.alt = 'ตัวอย่างสลิปที่เลือก';
  if (slip) img.src = URL.createObjectURL(slip);
  root.querySelector('#slipName').replaceChildren(...(slip ? [img, 'เปลี่ยนรูป'] : ['เลือกรูปสลิป']));
  return slip;
}
// Needs qrcode.js on the page; link is an <a download> that saves the picture
export function drawQr(canvas, text, link) {
  const qr = qrcode(0, 'M'), cell = 10, edge = 4;
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), g = canvas.getContext('2d');
  canvas.width = canvas.height = (n + edge * 2) * cell;
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#000';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect((x + edge) * cell, (y + edge) * cell, cell, cell);
  if (link) link.href = canvas.toDataURL('image/png');
}
