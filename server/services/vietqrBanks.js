// VietQR's bank list (api.vietqr.io/v2/banks): short name, 6-digit BIN, full
// name, logo. A VietQR payload names the bank by its BIN. Used by the Supporters
// page (bank details for payouts) and Tools → VietQR. Kept a day; when VietQR
// does not answer, the last list keeps serving.

const BANKS_TTL = 24 * 3600_000;
let banks = { at: 0, list: null };

const bankList = async () => {
    if (banks.list && Date.now() - banks.at < BANKS_TTL) return banks.list;
    try {
        const res = await fetch("https://api.vietqr.io/v2/banks", { signal: AbortSignal.timeout(10_000) });
        const json = await res.json();
        if (!Array.isArray(json?.data)) throw new Error("unexpected answer");
        banks = {
            at: Date.now(),
            // All of them, like /supporter-new's autocomplete on the shop.
            list: json.data.map((b) => ({ code: b.shortName, bin: String(b.bin), name: b.name, logo: b.logo || null })),
        };
        return banks.list;
    } catch (err) {
        if (banks.list) return banks.list;
        throw Object.assign(new Error(`Could not load the bank list from VietQR: ${err.message}`), { status: 502 });
    }
};

module.exports = { bankList };
