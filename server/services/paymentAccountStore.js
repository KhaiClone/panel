/**
 * paymentAccountStore.js
 * Danh sách tài khoản ngân hàng nhận tiền cho MỌI hệ thống thu tự động của
 * ArnTo-Auto (Auto Panel gia hạn/nâng RAM, Auto Quest lẻ + gói tháng, Auto
 * Badge, Deco Gift) và tài khoản đang được chọn (active).
 *
 * Vì sao nằm ở panel: trước đây tài khoản đích nằm cứng trong .env của
 * ArnTo-Auto (BANK_CODE / BANK_ACCOUNT / BANK_HOLDER), đổi là phải sửa .env +
 * restart bot. Giờ owner quản cả danh sách trên panel và tick một cái active;
 * bot đọc tài khoản active qua /api/external/pricing (kèm trong cùng lần fetch
 * bảng giá) rồi cache. Một tài khoản active chung cho mọi hệ thống — không chọn
 * riêng từng hệ thống (người dùng chốt 2026-12-06).
 *
 * .env BANK_* của bot vẫn còn, làm fallback: panel sập hoặc chưa đặt tài khoản
 * nào thì bot lùi về .env, không để QR 0 tài khoản mà ngừng bán.
 *
 * AutoBank khớp thanh toán chỉ bằng mã chuyển khoản (customId) trong kênh log
 * VietQR, không quan tâm tiền vào tài khoản nào — nên thêm/đổi tài khoản ở đây
 * chỉ đổi tài khoản mà QR trỏ tới; kênh log phải nhận được báo có của tài khoản
 * đó thì AutoBank mới xác nhận được (đó là việc cấu hình phía ngân hàng/VietQR,
 * không phải việc của panel).
 *
 * Số tài khoản là thứ in lên QR cho mọi khách thấy — không phải bí mật — nên
 * lưu thẳng trong DB (và đi theo backup) là chấp nhận được.
 */

const crypto = require("crypto");
const db = require("../db");

const KEY = "payment_accounts";

function _bad(message) {
    const e = new Error(message);
    e.status = 400;
    return e;
}

/** Trim + kiểm một trường bắt buộc, trả chuỗi đã trim. */
function _required(value, label, max) {
    const s = String(value ?? "").trim();
    if (!s) throw _bad(`${label} is required`);
    if (s.length > max) throw _bad(`${label} is too long (max ${max} characters)`);
    return s;
}

/**
 * Dựng một bản ghi tài khoản sạch từ input thô của UI.
 *   bankCode   — mã ngân hàng VietQR nhận (mã chữ như MB, VCB, TPB… hoặc BIN 6 số)
 *   bankAccount— số tài khoản (chữ/số, bỏ khoảng trắng)
 *   bankHolder — tên chủ tài khoản (giữ nguyên văn người nhập)
 *   label      — nhãn hiển thị trên panel; trống = dùng bankCode
 */
function _clean(input = {}) {
    const bankCode = _required(input.bankCode, "Bank code", 20);
    const bankAccount = _required(input.bankAccount, "Account number", 32).replace(/\s+/g, "");
    if (!/^[A-Za-z0-9]+$/.test(bankAccount)) {
        throw _bad("Account number may contain only letters and digits");
    }
    const bankHolder = _required(input.bankHolder, "Account holder", 64);
    const label = String(input.label ?? "").trim().slice(0, 40) || bankCode;
    return { bankCode, bankAccount, bankHolder, label };
}

/** { accounts: [...], activeId }, điền mặc định. */
async function _load() {
    const stored = (await db.get(KEY)) || {};
    const accounts = Array.isArray(stored.accounts) ? stored.accounts : [];
    const activeId = accounts.some((a) => a.id === stored.activeId) ? stored.activeId : null;
    return { accounts, activeId };
}

async function _save(state) {
    await db.set(KEY, state);
    return state;
}

/** Toàn bộ danh sách + id active (cho trang panel). */
async function list() {
    return _load();
}

/**
 * Tài khoản đang active, hoặc null khi chưa đặt. ArnTo-Auto đọc cái này qua
 * /api/external/pricing và lùi về .env khi null.
 */
async function active() {
    const { accounts, activeId } = await _load();
    const acc = accounts.find((a) => a.id === activeId);
    if (!acc) return null;
    return { bankCode: acc.bankCode, bankAccount: acc.bankAccount, bankHolder: acc.bankHolder, label: acc.label };
}

/** Thêm một tài khoản. Tài khoản đầu tiên tự thành active. */
async function add(input) {
    const state = await _load();
    const account = { id: crypto.randomBytes(4).toString("hex"), ..._clean(input) };
    state.accounts.push(account);
    if (!state.activeId) state.activeId = account.id;
    return _save(state);
}

/** Sửa một tài khoản đã có (giữ nguyên id + trạng thái active). */
async function update(id, input) {
    const state = await _load();
    const acc = state.accounts.find((a) => a.id === id);
    if (!acc) throw _bad("Account not found");
    Object.assign(acc, _clean({ ...acc, ...input }));
    return _save(state);
}

/**
 * Xoá một tài khoản. Nếu xoá đúng cái đang active thì chuyển active sang cái
 * còn lại đầu tiên (không còn cái nào thì về null → bot lùi về .env).
 */
async function remove(id) {
    const state = await _load();
    const before = state.accounts.length;
    state.accounts = state.accounts.filter((a) => a.id !== id);
    if (state.accounts.length === before) throw _bad("Account not found");
    if (state.activeId === id) state.activeId = state.accounts[0]?.id ?? null;
    return _save(state);
}

/** Chọn tài khoản active. */
async function setActive(id) {
    const state = await _load();
    if (!state.accounts.some((a) => a.id === id)) throw _bad("Account not found");
    state.activeId = id;
    return _save(state);
}

module.exports = { list, active, add, update, remove, setActive };
