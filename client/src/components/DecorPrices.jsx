import { useCallback, useEffect, useMemo, useState } from "react";
import api from "../api/client";
import { usePageAccess } from "../context/AuthContext";
import ConfirmModal from "./ConfirmModal";
import { fmtNum, money } from "../utils/format";

// ─────────────────────────────────────────────────────────────────────────────
//  Decor price table — the assistant's `prices` lookup, edited from the panel.
//
//  A row says "a decor whose Discord price is `original` sells for `price`".
//  Three types:
//    login           — selling an account that already owns the decor
//    gift            — gifting the decor (looked up by the Nitro original price)
//    gift-bundle-set — gifting a whole bundle, looked up by what is in it: each
//                      member's Nitro original × how many ("66000x2"). That is
//                      why bundles get their own table. (Before 2026-10-21 it
//                      was the SUM of the members' gift prices — `gift-bundle`,
//                      so a changed gift price dropped its bundles' prices; the
//                      old rows were moved and are listed for removal.)
//
//  A missing row makes the decor show 0đ on the shop site, so tiers that decors
//  actually use but have no price are called out at the top.
//
//  Gift and bundle rows also take a reseller price: what an active reseller
//  pays for a Deco Gift (ArnTo-Auto, or an order made on the panel). Empty =
//  the regular price. The public decor site never shows it.
// ─────────────────────────────────────────────────────────────────────────────

const TYPE_LABEL = { 0: "Avatar", 1: "Profile", 2: "Nameplate", 3: "Frame" };
const BUNDLE_SET = "gift-bundle-set";
// A bundle Discord sells as a single SKU with no individual decors to compose a
// price from: priced by the bundle's own sku_id (see decorService.js). Gift in
// one row, login in two (with-/without-Nitro, as the bundle shows two).
const BUNDLE_SKU = "gift-bundle-sku";
const BUNDLE_SKU_LOGIN_N = "login-bundle-sku-nitro";
const BUNDLE_SKU_LOGIN_NN = "login-bundle-sku-nonitro";

/** A bundle composition [{ original, count }] → "2 × 66,000 + 1 × 99,000". */
const compositionLabel = (members) => members.map((m) => `${m.count} × ${fmtNum(m.original)}`).join(" + ");
/** "66000x1+99000x2" → the same, for a key on its own. */
const keyLabel = (key) =>
    compositionLabel(
        String(key)
            .split("+")
            .map((part) => {
                const [original, count] = part.split("x").map(Number);
                return { original, count };
            }),
    );
const tierLabel = (type, original) => (type === BUNDLE_SET ? keyLabel(original) : money(original));

const th = {
    padding: "6px 8px",
    fontWeight: 500,
    textAlign: "left",
    whiteSpace: "nowrap",
};
const td = { padding: "6px 8px", verticalAlign: "middle" };

// A decor tier is unpriced when a decor sells a way that needs it and that
// price is missing. The counts only include ways that are switched on (the
// Decor tab's sale switches); `gift` is looked up with the Nitro original only,
// so a tier used only as a non-Nitro price (giftCount 0) never needs one.
const unpriced = (t) =>
    (t.loginCount > 0 && t.login === null) ||
    (t.giftCount > 0 && t.gift === null);

// A no-components bundle is unpriced when a way it actually sells has no price.
const skuUnpriced = (t) =>
    (t.sells?.gift && t.giftBundle === null) ||
    (t.sells?.loginWithNitro && t.loginWithNitro === null) ||
    (t.sells?.loginWithoutNitro && t.loginWithoutNitro === null);

// Accepts "111000", "111.000", "111,000" — panel users paste all three.
const parseAmount = (raw) => {
    const cleaned = String(raw).replace(/[.,\s]/g, "");
    if (cleaned === "") return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
};

/**
 * One editable price cell. Saves on blur or Enter, and only when the value
 * actually changed — so tabbing through the table does not fire writes.
 * A set price also gets a ✕ that asks before removing it (emptying the field
 * still removes it too).
 */
function PriceCell({ type, original, value, onSave, onClear, onRemove, needed = true, placeholder, title, disabled = false }) {
    const { canEdit } = usePageAccess("decors");
    const [draft, setDraft] = useState(value === null ? "" : String(value));
    const [state, setState] = useState(null); // "saving" | "saved" | "error"

    useEffect(() => {
        setDraft(value === null ? "" : String(value));
    }, [value]);

    const commit = async () => {
        const parsed = parseAmount(draft);
        if (Number.isNaN(parsed)) {
            setState("error");
            return;
        }
        if (parsed === value) {
            setState(null);
            return;
        }
        setState("saving");
        try {
            if (parsed === null) await onClear(type, original);
            else await onSave(type, original, parsed);
            setState("saved");
            setTimeout(() => setState(null), 1200);
        } catch (err) {
            setState("error");
            alert(
                err.response?.data?.message ||
                    err.response?.data?.error ||
                    "Could not save this price",
            );
        }
    };

    const border =
        state === "error"
            ? "var(--danger)"
            : state === "saved"
              ? "var(--success)"
              : value === null && needed
                ? "var(--warning, #f59e0b)"
                : "var(--border)";

    return (
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <input
                className="input mono"
                inputMode="numeric"
                placeholder={placeholder ?? (needed ? "not set" : "not needed")}
                value={draft}
                disabled={!canEdit || disabled || state === "saving"}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                    if (e.key === "Enter") e.target.blur();
                    if (e.key === "Escape")
                        setDraft(value === null ? "" : String(value));
                }}
                title={title ?? "Leave empty (or press ✕) to remove this price"}
                style={{
                    width: 120,
                    padding: "5px 8px",
                    fontSize: 12,
                    borderColor: border,
                }}
            />
            {canEdit && value !== null && onRemove && (
                <button
                    type="button"
                    className="btn-ghost"
                    title="Remove this price"
                    aria-label={`Remove the ${type} price for ${original}`}
                    disabled={state === "saving"}
                    onClick={() => onRemove(type, original)}
                    style={{
                        padding: "3px 7px",
                        fontSize: 12,
                        lineHeight: 1,
                        color: "var(--danger)",
                    }}
                >
                    ✕
                </button>
            )}
        </div>
    );
}

/** A gift / bundle tier's reseller price — the tier needs its regular price first. */
function ResellerCell({ type, original, regular, value, onSave }) {
    return (
        <PriceCell
            type={type}
            original={original}
            value={value}
            onSave={onSave}
            onClear={(ty, o) => onSave(ty, o, null)}
            needed={false}
            disabled={regular === null}
            placeholder={regular === null ? "set the price first" : "regular price"}
            title="What an active reseller pays for a Deco Gift. Empty = the regular price."
        />
    );
}

/**
 * "USED BY" cell: the count, and every decor / bundle on that tier when
 * opened. Tiers with no price start open — those are the ones to fix.
 */
function UsedBy({ unit, items, missing }) {
    const [open, setOpen] = useState(missing);

    useEffect(() => {
        if (missing) setOpen(true);
    }, [missing]);

    if (items.length === 0)
        return <span style={{ color: "var(--text-dim)" }}>unused</span>;

    return (
        <div>
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                title={open ? "Hide the list" : "Show every one"}
                style={{
                    background: "none",
                    border: "none",
                    padding: 0,
                    font: "inherit",
                    color: "inherit",
                    cursor: "pointer",
                    textAlign: "left",
                }}
            >
                <span style={{ color: "var(--text-dim)" }}>
                    {open ? "▾" : "▸"}
                </span>{" "}
                {items.length} {unit}
                {!open && (
                    <span style={{ color: "var(--text-dim)" }}>
                        {" "}
                        · {items[0].name}
                        {items.length > 1 && ` +${items.length - 1}`}
                    </span>
                )}
            </button>
            {open && (
                <div
                    style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 4,
                        marginTop: 6,
                    }}
                >
                    {items.map((d) => (
                        <span
                            key={d.sku_id}
                            title={`SKU ${d.sku_id}`}
                            style={{
                                padding: "2px 8px",
                                borderRadius: 999,
                                fontSize: 11,
                                background: "var(--bg-input)",
                                border: `1px solid ${missing ? "var(--warning-border)" : "var(--border)"}`,
                                color: "var(--text)",
                            }}
                        >
                            {d.name}
                            {d.type !== 1000 && (
                                <span style={{ color: "var(--text-dim)" }}>
                                    {" "}
                                    · {TYPE_LABEL[d.type] ?? d.type}
                                </span>
                            )}
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}

function AddTierForm({ onSave }) {
    const [type, setType] = useState("login");
    const [original, setOriginal] = useState("");
    const [price, setPrice] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        const o = parseAmount(original);
        const p = parseAmount(price);
        if (o === null || p === null || Number.isNaN(o) || Number.isNaN(p)) {
            alert("Enter both the original amount and the selling price.");
            return;
        }
        setBusy(true);
        try {
            await onSave(type, o, p);
            setOriginal("");
            setPrice("");
        } catch (err) {
            alert(
                err.response?.data?.message ||
                    err.response?.data?.error ||
                    "Could not add this tier",
            );
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 8,
                padding: "10px 16px",
                borderTop: "1px solid var(--border-light)",
            }}
        >
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Add tier
            </span>
            <select
                className="input"
                style={{ width: "auto", padding: "5px 8px", fontSize: 12 }}
                value={type}
                onChange={(e) => setType(e.target.value)}
            >
                <option value="login">login</option>
                <option value="gift">gift</option>
            </select>
            <input
                className="input mono"
                style={{ width: 130, padding: "5px 8px", fontSize: 12 }}
                placeholder="original"
                value={original}
                onChange={(e) => setOriginal(e.target.value)}
            />
            <span style={{ color: "var(--text-dim)" }}>→</span>
            <input
                className="input mono"
                style={{ width: 130, padding: "5px 8px", fontSize: 12 }}
                placeholder="selling price"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Enter") submit();
                }}
            />
            <button
                type="button"
                className="btn-primary"
                style={{ padding: "5px 12px", fontSize: 12 }}
                disabled={busy}
                onClick={submit}
            >
                {busy ? "Saving…" : "Add"}
            </button>
        </div>
    );
}

export default function DecorPrices({ onChange }) {
    const { canEdit } = usePageAccess("decors");
    const [data, setData] = useState(null);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    const [onlyMissing, setOnlyMissing] = useState(false);
    // { type, original, used } while the ✕ confirmation is open.
    const [removing, setRemoving] = useState(null);

    const fetchPrices = useCallback(async () => {
        try {
            const res = await api.get("/decors/prices");
            setData(res.data);
            setError("");
        } catch (err) {
            setError(
                err.response?.data?.message ||
                    err.response?.data?.error ||
                    "Could not load the price table",
            );
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchPrices();
    }, [fetchPrices]);

    // Every write changes what the shop charges, so refresh both this table
    // (bundle totals shift when a member's gift price changes) and the decor
    // list next to it.
    const afterWrite = async () => {
        await fetchPrices();
        onChange?.();
    };
    const save = async (type, original, price) => {
        await api.put("/decors/prices", { type, original, price });
        await afterWrite();
    };
    const clear = async (type, original) => {
        await api.delete(`/decors/prices/${type}/${encodeURIComponent(original)}`);
        await afterWrite();
    };
    const [legacyAsk, setLegacyAsk] = useState(false);
    const removeLegacy = async () => {
        setLegacyAsk(false);
        try {
            await api.delete("/decors/prices/legacy-bundles");
            await fetchPrices();
        } catch (err) {
            alert(err.response?.data?.message || err.response?.data?.error || "Could not remove the old bundle tiers");
        }
    };
    // Reseller prices change nothing the decor list shows: only this table reloads.
    const saveReseller = async (type, original, resellerPrice) => {
        await api.put("/decors/prices/reseller", { type, original, resellerPrice });
        await fetchPrices();
    };
    const askRemove = (type, original, used) =>
        setRemoving({ type, original, used });
    const confirmRemove = async () => {
        const { type, original } = removing;
        setRemoving(null);
        try {
            await clear(type, original);
        } catch (err) {
            alert(
                err.response?.data?.message ||
                    err.response?.data?.error ||
                    "Could not remove this price",
            );
        }
    };

    // A tier is a problem when decors use it but it has no price: those decors
    // are being served at 0đ right now.
    const gaps = useMemo(() => {
        if (!data) return { decor: [], bundle: [], skuBundle: [], decorCount: 0, bundleCount: 0 };
        const decor = data.decorTiers.filter(unpriced);
        const bundle = data.bundleTiers.filter(
            (t) => t.bundleCount > 0 && t.giftBundle === null,
        );
        const skuBundle = (data.skuBundleTiers || []).filter(skuUnpriced);
        return {
            decor,
            bundle,
            skuBundle,
            decorCount: decor.reduce((n, t) => n + t.decorCount, 0),
            bundleCount: bundle.reduce((n, t) => n + t.bundleCount, 0),
        };
    }, [data]);

    if (loading)
        return (
            <div
                className="card"
                style={{
                    padding: 24,
                    textAlign: "center",
                    color: "var(--text-muted)",
                    fontSize: 13,
                }}
            >
                Loading price table…
            </div>
        );

    if (error)
        return (
            <div
                className="card"
                style={{
                    padding: "12px 16px",
                    color: "var(--danger)",
                    fontSize: 13,
                }}
            >
                {error}
            </div>
        );

    const decorTiers = onlyMissing ? gaps.decor : data.decorTiers;
    const bundleTiers = onlyMissing ? gaps.bundle : data.bundleTiers;
    const skuBundleTiers = onlyMissing ? gaps.skuBundle : data.skuBundleTiers || [];

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {removing && (
                <ConfirmModal
                    title={`Remove the ${removing.type === BUNDLE_SET ? "bundle" : removing.type} price for ${tierLabel(removing.type, removing.original)}?`}
                    message={
                        removing.used > 0
                            ? `${removing.used} ${removing.type === BUNDLE_SET ? "bundle(s)" : "decor(s)"} still use this tier: they show 0 VND / "no price tier yet" until you set a new price. The row stays in the table for as long as they use it.`
                            : "Nothing uses this tier any more — the row disappears from the table."
                    }
                    confirmText="Remove"
                    onConfirm={confirmRemove}
                    onCancel={() => setRemoving(null)}
                />
            )}
            {legacyAsk && (
                <ConfirmModal
                    title={`Remove ${data.legacyBundleTiers.length} old bundle tier(s)?`}
                    message="They are keyed by the old sum of gift prices and the panel no longer reads them. Before ArnTo-assistant is updated, its /decor-find still shows bundle gift prices from them."
                    confirmText="Remove"
                    onConfirm={removeLegacy}
                    onCancel={() => setLegacyAsk(false)}
                />
            )}
            <div
                style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 12,
                }}
            >
                <div style={{ flex: 1, minWidth: 260 }}>
                    <h3 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>
                        Price table
                    </h3>
                    <p
                        style={{
                            fontSize: 12,
                            color: "var(--text-muted)",
                            margin: "4px 0 0",
                        }}
                    >
                        Maps a Discord original price to what the shop charges.
                        Replaces <code>/decor-price</code>. Empty a field to
                        remove that tier — a reseller field, to charge
                        resellers the regular price again.
                    </p>
                </div>
                <label
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12,
                        color: "var(--text-muted)",
                        cursor: "pointer",
                    }}
                >
                    <input
                        type="checkbox"
                        checked={onlyMissing}
                        onChange={(e) => setOnlyMissing(e.target.checked)}
                    />
                    Only unpriced tiers
                </label>
            </div>

            {(gaps.decor.length > 0 ||
                gaps.bundle.length > 0 ||
                gaps.skuBundle.length > 0) && (
                <div
                    style={{
                        padding: "10px 14px",
                        borderRadius: 8,
                        fontSize: 13,
                        background: "var(--danger-bg)",
                        color: "var(--danger)",
                        border: "1px solid var(--danger-border)",
                    }}
                >
                    {gaps.decor.length} decor tier(s) and{" "}
                    {gaps.bundle.length + gaps.skuBundle.length} bundle tier(s)
                    have no price — {gaps.decorCount} decor(s) and{" "}
                    {gaps.bundleCount + gaps.skuBundle.length} bundle(s) are
                    showing 0 VND on the shop right now.
                </div>
            )}

            {data.migration?.conflicts?.length > 0 && (
                <div
                    style={{
                        padding: "10px 14px",
                        borderRadius: 8,
                        fontSize: 13,
                        background: "var(--warning-bg)",
                        color: "var(--warning)",
                        border: "1px solid var(--warning-border)",
                    }}
                >
                    When bundle prices moved to compositions, these had more
                    than one old price — set the one you want in the bundle
                    table:
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                        {data.migration.conflicts.map((c) => (
                            <li key={c.key}>
                                <b>{keyLabel(c.key)}</b>:{" "}
                                {c.options
                                    .map((o) => `${money(o.price)} (${o.bundles.join(", ")})`)
                                    .join(" or ")}
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {data.legacyBundleTiers?.length > 0 && (
                <div
                    style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 10,
                        padding: "10px 14px",
                        borderRadius: 8,
                        fontSize: 13,
                        background: "var(--bg-input)",
                        border: "1px solid var(--border)",
                        color: "var(--text-muted)",
                    }}
                >
                    <span style={{ flex: 1, minWidth: 240 }}>
                        {data.legacyBundleTiers.length} old bundle tier(s) keyed
                        by the sum of gift prices are no longer used
                        {data.migration?.moved
                            ? ` — their prices moved to ${data.migration.moved} composition(s) below`
                            : ""}
                        . Remove them once ArnTo-assistant is updated.
                    </span>
                    {canEdit && (
                        <button
                            type="button"
                            className="btn-ghost btn-sm"
                            onClick={() => setLegacyAsk(true)}
                        >
                            Remove old tiers
                        </button>
                    )}
                </div>
            )}

            <div className="card" style={{ padding: 0, overflow: "hidden" }}>
                <div
                    style={{
                        padding: "12px 16px",
                        borderBottom: "1px solid var(--border-light)",
                    }}
                >
                    <h4 style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>
                        Decor tiers ({data.decorTiers.length})
                    </h4>
                    <p
                        style={{
                            fontSize: 11,
                            color: "var(--text-dim)",
                            margin: "3px 0 0",
                        }}
                    >
                        <code>login</code> is looked up with both the Nitro and
                        the non-Nitro original; <code>gift</code> only with the
                        Nitro one.
                    </p>
                </div>
                <div style={{ maxHeight: 460, overflow: "auto" }}>
                    <table
                        style={{
                            width: "100%",
                            borderCollapse: "collapse",
                            fontSize: 13,
                            minWidth: 780,
                        }}
                    >
                        <thead>
                            <tr
                                style={{
                                    color: "var(--text-dim)",
                                    fontSize: 11,
                                }}
                            >
                                <th style={th}>ORIGINAL</th>
                                <th style={th}>LOGIN</th>
                                <th style={th}>GIFT</th>
                                <th style={th}>GIFT · RESELLER</th>
                                <th style={th}>USED BY</th>
                            </tr>
                        </thead>
                        <tbody>
                            {decorTiers.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={5}
                                        style={{
                                            ...td,
                                            textAlign: "center",
                                            color: "var(--text-dim)",
                                            padding: 20,
                                        }}
                                    >
                                        Nothing here.
                                    </td>
                                </tr>
                            ) : (
                                decorTiers.map((t) => (
                                    <tr
                                        key={t.original}
                                        style={{
                                            borderTop:
                                                "1px solid var(--border-light)",
                                        }}
                                    >
                                        <td
                                            className="mono"
                                            style={{ ...td, fontWeight: 600 }}
                                        >
                                            {money(t.original)}
                                        </td>
                                        <td style={td}>
                                            <PriceCell
                                                type="login"
                                                original={t.original}
                                                value={t.login}
                                                onSave={save}
                                                onClear={clear}
                                                onRemove={(ty, o) =>
                                                    askRemove(ty, o, t.loginCount)
                                                }
                                                needed={
                                                    t.decorCount === 0 ||
                                                    t.loginCount > 0
                                                }
                                            />
                                        </td>
                                        <td style={td}>
                                            <PriceCell
                                                type="gift"
                                                original={t.original}
                                                value={t.gift}
                                                onSave={save}
                                                onClear={clear}
                                                onRemove={(ty, o) =>
                                                    askRemove(ty, o, t.giftCount)
                                                }
                                                needed={
                                                    t.decorCount === 0 ||
                                                    t.giftCount > 0
                                                }
                                            />
                                        </td>
                                        <td style={td}>
                                            <ResellerCell
                                                type="gift"
                                                original={t.original}
                                                regular={t.gift}
                                                value={t.giftReseller ?? null}
                                                onSave={saveReseller}
                                            />
                                        </td>
                                        <td
                                            style={{
                                                ...td,
                                                color: "var(--text-muted)",
                                                fontSize: 12,
                                            }}
                                        >
                                            <UsedBy
                                                unit="decor"
                                                items={t.decors}
                                                missing={unpriced(t)}
                                            />
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
                {canEdit && <AddTierForm onSave={save} />}
            </div>

            <div className="card" style={{ padding: 0, overflow: "hidden" }}>
                <div
                    style={{
                        padding: "12px 16px",
                        borderBottom: "1px solid var(--border-light)",
                    }}
                >
                    <h4 style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>
                        Bundle gift tiers ({data.bundleTiers.length})
                    </h4>
                    <p
                        style={{
                            fontSize: 11,
                            color: "var(--text-dim)",
                            margin: "3px 0 0",
                        }}
                    >
                        Keyed by what is in the bundle: each member&apos;s
                        Discord (Nitro) price × how many. Changing a
                        decor&apos;s gift price above does not touch them.
                    </p>
                </div>
                <div style={{ maxHeight: 400, overflow: "auto" }}>
                    <table
                        style={{
                            width: "100%",
                            borderCollapse: "collapse",
                            fontSize: 13,
                            minWidth: 700,
                        }}
                    >
                        <thead>
                            <tr
                                style={{
                                    color: "var(--text-dim)",
                                    fontSize: 11,
                                }}
                            >
                                <th style={th}>IN THE BUNDLE</th>
                                <th style={th}>BUNDLE PRICE</th>
                                <th style={th}>RESELLER</th>
                                <th style={th}>USED BY</th>
                            </tr>
                        </thead>
                        <tbody>
                            {bundleTiers.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={4}
                                        style={{
                                            ...td,
                                            textAlign: "center",
                                            color: "var(--text-dim)",
                                            padding: 20,
                                        }}
                                    >
                                        Nothing here.
                                    </td>
                                </tr>
                            ) : (
                                bundleTiers.map((t) => (
                                    <tr
                                        key={t.key}
                                        style={{
                                            borderTop:
                                                "1px solid var(--border-light)",
                                        }}
                                    >
                                        <td style={td}>
                                            <div
                                                className="mono"
                                                style={{ fontWeight: 600, whiteSpace: "nowrap" }}
                                            >
                                                {compositionLabel(t.members)}
                                            </div>
                                            <div className="cell-sub">
                                                {t.memberCount} decor(s) · Discord prices, VND
                                            </div>
                                        </td>
                                        <td style={td}>
                                            <PriceCell
                                                type={BUNDLE_SET}
                                                original={t.key}
                                                value={t.giftBundle}
                                                onSave={save}
                                                onClear={clear}
                                                onRemove={(ty, o) =>
                                                    askRemove(ty, o, t.bundleCount)
                                                }
                                            />
                                        </td>
                                        <td style={td}>
                                            <ResellerCell
                                                type={BUNDLE_SET}
                                                original={t.key}
                                                regular={t.giftBundle}
                                                value={t.giftBundleReseller ?? null}
                                                onSave={saveReseller}
                                            />
                                        </td>
                                        <td
                                            style={{
                                                ...td,
                                                color: "var(--text-muted)",
                                                fontSize: 12,
                                            }}
                                        >
                                            <UsedBy
                                                unit="bundle"
                                                items={t.bundles}
                                                missing={t.giftBundle === null}
                                            />
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {data.skuBundleTiers?.length > 0 && (
                <div className="card" style={{ padding: 0, overflow: "hidden" }}>
                    <div
                        style={{
                            padding: "12px 16px",
                            borderBottom: "1px solid var(--border-light)",
                        }}
                    >
                        <h4 style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>
                            Bundle tiers · no components (
                            {data.skuBundleTiers.length})
                        </h4>
                        <p
                            style={{
                                fontSize: 11,
                                color: "var(--text-dim)",
                                margin: "3px 0 0",
                            }}
                        >
                            Bundles Discord sells as a single item with no
                            individual decors to add up. Priced on their own, by
                            the bundle itself — set the login and gift prices
                            here.
                        </p>
                    </div>
                    <div style={{ maxHeight: 400, overflow: "auto" }}>
                        <table
                            style={{
                                width: "100%",
                                borderCollapse: "collapse",
                                fontSize: 13,
                                minWidth: 820,
                            }}
                        >
                            <thead>
                                <tr
                                    style={{
                                        color: "var(--text-dim)",
                                        fontSize: 11,
                                    }}
                                >
                                    <th style={th}>BUNDLE</th>
                                    <th style={th}>LOGIN · NITRO</th>
                                    <th style={th}>LOGIN · NO NITRO</th>
                                    <th style={th}>GIFT</th>
                                    <th style={th}>GIFT · RESELLER</th>
                                </tr>
                            </thead>
                            <tbody>
                                {skuBundleTiers.length === 0 ? (
                                    <tr>
                                        <td
                                            colSpan={5}
                                            style={{
                                                ...td,
                                                textAlign: "center",
                                                color: "var(--text-dim)",
                                                padding: 20,
                                            }}
                                        >
                                            Nothing here.
                                        </td>
                                    </tr>
                                ) : (
                                    skuBundleTiers.map((t) => (
                                        <tr
                                            key={t.sku_id}
                                            style={{
                                                borderTop:
                                                    "1px solid var(--border-light)",
                                            }}
                                        >
                                            <td style={td}>
                                                <div style={{ fontWeight: 600 }}>
                                                    {t.name}
                                                </div>
                                                <div
                                                    className="cell-sub mono"
                                                    title={`SKU ${t.sku_id}`}
                                                >
                                                    {t.sku_id}
                                                </div>
                                            </td>
                                            <td style={td}>
                                                <PriceCell
                                                    type={BUNDLE_SKU_LOGIN_N}
                                                    original={t.sku_id}
                                                    value={t.loginWithNitro}
                                                    onSave={save}
                                                    onClear={clear}
                                                    needed={
                                                        t.sells
                                                            ?.loginWithNitro ??
                                                        true
                                                    }
                                                    placeholder={
                                                        t.sells?.loginWithNitro
                                                            ? "not set"
                                                            : "not sold"
                                                    }
                                                />
                                            </td>
                                            <td style={td}>
                                                <PriceCell
                                                    type={BUNDLE_SKU_LOGIN_NN}
                                                    original={t.sku_id}
                                                    value={t.loginWithoutNitro}
                                                    onSave={save}
                                                    onClear={clear}
                                                    needed={
                                                        t.sells
                                                            ?.loginWithoutNitro ??
                                                        true
                                                    }
                                                    placeholder={
                                                        t.sells
                                                            ?.loginWithoutNitro
                                                            ? "not set"
                                                            : "not sold"
                                                    }
                                                />
                                            </td>
                                            <td style={td}>
                                                <PriceCell
                                                    type={BUNDLE_SKU}
                                                    original={t.sku_id}
                                                    value={t.giftBundle}
                                                    onSave={save}
                                                    onClear={clear}
                                                    needed={
                                                        t.sells?.gift ?? true
                                                    }
                                                    placeholder={
                                                        t.sells?.gift
                                                            ? "not set"
                                                            : "not sold"
                                                    }
                                                />
                                            </td>
                                            <td style={td}>
                                                <ResellerCell
                                                    type={BUNDLE_SKU}
                                                    original={t.sku_id}
                                                    regular={t.giftBundle}
                                                    value={
                                                        t.giftBundleReseller ??
                                                        null
                                                    }
                                                    onSave={saveReseller}
                                                />
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
}
