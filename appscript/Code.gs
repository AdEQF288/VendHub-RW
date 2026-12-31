// VendHub to Google Sheets. Paste into Extensions > Apps Script of a Google Sheet, next to Index.html.
// The Sheet is a copy: editing it changes nothing in the shop, and the next sync writes over these columns.
const API = 'https://gwoomcisjlqgthdugmjz.supabase.co/rest/v1/rpc/sheet_export';
const PUBLIC_KEY = 'sb_publishable_4qQVT7jbkr18CjCxS8d_Iw_JlfduLVb';

const STATUS = {
  awaiting_payment: 'รอจ่ายเงิน', awaiting_review: 'รอตรวจสลิป', paid: 'จ่ายแล้ว รอส่งของ', collected: 'ส่งของแล้ว',
  active: 'กำลังเช่า', ended: 'หมดสัญญา', rejected: 'สลิปไม่ผ่าน', expired: 'หมดเวลาจ่าย', cancelled: 'ยกเลิก',
};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('VendHub').addItem('เชื่อมต่อร้าน', 'connect').addItem('ดึงข้อมูลตอนนี้', 'sync').addToUi();
}

function connect() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.prompt('เชื่อมต่อร้าน', 'วางรหัสเชื่อมต่อจากหน้าเจ้าของตู้', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  const key = answer.getResponseText().trim();
  pull_(key); // a wrong key stops here, before anything is saved
  PropertiesService.getScriptProperties().setProperty('KEY', key);
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sync').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(5).create();
  sync();
  ui.alert('เชื่อมต่อแล้ว ข้อมูลจะอัปเดตทุก 5 นาที');
}

function sync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    const d = pull_();
    write_('ออเดอร์', ['เลขที่', 'สั่งเมื่อ', 'ช่อง', 'สินค้า', 'จำนวน', 'ยอด (บาท)', 'สถานะ', 'ตรวจเมื่อ', 'ผู้ขาย'],
      d.orders.map(o => [o.no, date_(o.created_at), o.slot_id, text_(o.item_name), o.qty, o.amount, STATUS[o.status] || o.status, date_(o.reviewed_at), text_(o.seller || 'เจ้าของตู้')]));
    write_('การเช่า', ['เลขที่', 'ขอเมื่อ', 'ช่อง', 'ร้าน', 'สินค้าที่ขาย', 'ค่าเช่า (บาท)', 'สถานะ', 'เริ่ม', 'หมดสัญญา'],
      d.rentals.map(r => [r.no, date_(r.created_at), r.slot_id, text_(r.shop_name), text_(r.goods), r.amount, STATUS[r.status] || r.status, date_(r.starts_at), date_(r.ends_at)]));
    write_('ค้างจ่ายผู้เช่า', ['ร้าน', 'ค้างจ่าย (บาท)'], d.balances.map(b => [text_(b.shop_name), b.balance]));
  } finally { lock.releaseLock(); }
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('ยอดขาย VendHub').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Called by Index.html. Refuses everyone but the owner of this script, even if it is deployed to "Anyone".
function getSummary() {
  const me = Session.getEffectiveUser().getEmail();
  if (!me || Session.getActiveUser().getEmail() !== me) throw new Error('หน้านี้เปิดได้เฉพาะเจ้าของชีต');
  return pull_();
}

function pull_(key) {
  key = key || PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key) throw new Error('ยังไม่ได้เชื่อมต่อ เปิดชีตแล้วเลือกเมนู VendHub > เชื่อมต่อร้าน');
  const res = UrlFetchApp.fetch(API, {method: 'post', contentType: 'application/json', headers: {apikey: PUBLIC_KEY}, payload: JSON.stringify({p_key: key}), muteHttpExceptions: true});
  if (res.getResponseCode() === 200) return JSON.parse(res.getContentText());
  throw new Error(res.getContentText().includes('bad_key') ? 'รหัสเชื่อมต่อไม่ถูกต้องหรือถูกเปลี่ยนแล้ว สร้างรหัสใหม่ที่หน้าเจ้าของตู้' : 'เชื่อมต่อร้านไม่ได้ (' + res.getResponseCode() + ') ลองใหม่อีกครั้ง');
}

function write_(name, head, rows) {
  const book = SpreadsheetApp.getActive(), sheet = book.getSheetByName(name) || book.insertSheet(name);
  sheet.getRange(1, 1, sheet.getMaxRows(), head.length).clearContent();
  const missing = rows.length + 1 - sheet.getMaxRows();
  if (missing > 0) sheet.insertRowsAfter(sheet.getMaxRows(), missing);
  sheet.getRange(1, 1, rows.length + 1, head.length).setValues([head].concat(rows));
  sheet.setFrozenRows(1);
}

const date_ = t => t ? new Date(t) : '';
// Tenants choose these words; the quote stops Sheets from running them as a formula
const text_ = s => /^[\s'=+\-@]/.test(s) ? "'" + s : s;
