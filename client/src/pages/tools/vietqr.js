// VietQR payloads (EMVCo QR, NAPAS 247) for Tools → VietQR: the string a bank
// app reads from the QR. Built the same way as ArnTo-Auto's functions/vietQr.js,
// which matches api.vietqr.io's QR character for character — so a QR from here
// and one from the bots read the same. No imports, so scripts/vietqr.test.js
// runs it in Node.
//
//   00 "01"         payload format
//   01 "11" | "12"  static (no amount) | dynamic (with an amount)
//   38              merchant account: 00 GUID A000000727 (NAPAS),
//                   01 { 00 bank BIN, 01 account or card number },
//                   02 QRIBFTTA (to an account) | QRIBFTTC (to a card)
//   53 "704"        VND
//   54              amount (whole dong)
//   58 "VN"
//   62 { 08 note }  what the transfer says
//   63              CRC-16/CCITT-FALSE of everything before it, "6304" included

export class VietQrError extends Error {}
const fail = (m) => {
    throw new VietQrError(m);
};

const NAPAS = "A000000727";
export const NOTE_MAX = 50;
export const AMOUNT_MAX = 9_999_999_999_999; // field 54 holds 13 digits

export const tlv = (id, value) => {
    const v = String(value);
    if (v.length > 99) fail(`Field ${id} is longer than 99 characters.`);
    return `${id}${String(v.length).padStart(2, "0")}${v}`;
};

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) of the UTF-8 bytes, as 4 hex digits. */
export const crc16 = (str) => {
    let crc = 0xffff;
    for (const byte of new TextEncoder().encode(str)) {
        crc ^= byte << 8;
        for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc.toString(16).toUpperCase().padStart(4, "0");
};

/**
 * What a bank app accepts as a note: no accents ("Chuyển tiền" → "Chuyen tien"),
 * letters, digits and spaces only — as api.vietqr.io does — at most NOTE_MAX.
 * { note, changed } — changed: something the user typed was left out.
 */
export const cleanNote = (text) => {
    const raw = String(text ?? "");
    const note = raw
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .replace(/[^A-Za-z0-9 ]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, NOTE_MAX);
    return { note, changed: note !== raw.replace(/\s+/g, " ").trim() };
};

/**
 * The VietQR string for { bin, account, amount?, note?, card? }.
 * amount: whole VND, or empty for a QR the payer types the amount into.
 */
export const buildPayload = ({ bin, account, amount, note, card = false }) => {
    const b = String(bin ?? "").trim();
    const acc = String(account ?? "").replace(/\s+/g, "");
    if (!/^\d{6}$/.test(b)) fail("Pick the bank.");
    if (!acc) fail(card ? "Type the card number." : "Type the account number.");
    if (!/^[0-9A-Za-z]{1,19}$/.test(acc)) fail("An account number is letters and digits only, 19 at most.");
    const hasAmount = amount !== null && amount !== undefined && amount !== "";
    if (hasAmount) {
        if (!Number.isInteger(amount) || amount < 1) fail("The amount is a whole number of dong, 1 or more.");
        if (amount > AMOUNT_MAX) fail("The amount is too large for a VietQR.");
    }
    const n = note ? cleanNote(note).note : "";
    const body =
        tlv("00", "01") +
        tlv("01", hasAmount ? "12" : "11") +
        tlv("38", tlv("00", NAPAS) + tlv("01", tlv("00", b) + tlv("01", acc)) + tlv("02", card ? "QRIBFTTC" : "QRIBFTTA")) +
        tlv("53", "704") +
        (hasAmount ? tlv("54", String(amount)) : "") +
        tlv("58", "VN") +
        (n ? tlv("62", tlv("08", n)) : "") +
        "6304";
    return body + crc16(body);
};

/** "id len value …" → { id: value }, or a VietQrError where it breaks. */
const readTlv = (s, where) => {
    const out = {};
    let i = 0;
    while (i < s.length) {
        const id = s.slice(i, i + 2);
        const len = Number(s.slice(i + 2, i + 4));
        if (!/^\d{2}$/.test(id) || !/^\d{2}$/.test(s.slice(i + 2, i + 4)) || i + 4 + len > s.length) {
            fail(`Not a VietQR: the data breaks off${where ? ` inside field ${where}` : ""} at character ${i + 1}.`);
        }
        out[id] = s.slice(i + 4, i + 4 + len);
        i += 4 + len;
    }
    return out;
};

/**
 * Read a VietQR string back: { bin, account, card, amount, note, crcOk, napas }.
 * Throws VietQrError when it is not an EMVCo QR at all.
 */
export const parsePayload = (text) => {
    const s = String(text ?? "").trim();
    if (!s) fail("Paste a VietQR string.");
    const top = readTlv(s);
    if (top["00"] !== "01") fail("Not an EMVCo QR: it does not start with 000201.");
    const crcAt = s.lastIndexOf("6304");
    const crcOk = crcAt >= 0 && crcAt + 8 === s.length && crc16(s.slice(0, crcAt + 4)) === s.slice(crcAt + 4).toUpperCase();
    const m = top["38"] ? readTlv(top["38"], "38") : {};
    const who = m["01"] ? readTlv(m["01"], "38/01") : {};
    const extra = top["62"] ? readTlv(top["62"], "62") : {};
    return {
        napas: m["00"] === NAPAS,
        bin: who["00"] || null,
        account: who["01"] || null,
        card: m["02"] === "QRIBFTTC",
        service: m["02"] || null,
        amount: top["54"] ? Number(top["54"]) : null,
        currency: top["53"] || null,
        note: extra["08"] || null,
        crcOk,
    };
};
