import { useCallback, useEffect, useMemo, useState } from "react";
import api from "../api/client";
import { useAuth, usePageAccess } from "../context/AuthContext";
import { DataTable, Field, Notice, PageHeader, StatusBadge, Toggle } from "../components/ui";
import { fmtNum } from "../utils/format";

// ─────────────────────────────────────────────────────────────────────────────
//  Pricing — the price list of the auto systems.
//
//  Flat prices per tier: each tier has one fixed price that does NOT depend on
//  the tier the customer already has, nor on Nitro. Game Time / Game Variety are
//  sold to every account, Nitro or not (the panel reads progress with the
//  customer's own token).
//
//  Each tier's threshold is a Discord value, hard-coded in pricingStore.js and
//  not editable here — this page only sets prices and turns them on or off.
//
//  Reseller prices: what an active reseller (the Resellers page) pays instead.
//  Empty = they pay the regular price; a tier still needs its regular price and
//  its switch to be on sale at all.
// ─────────────────────────────────────────────────────────────────────────────

const RARITY_COLOR = {
    common: "var(--text-muted)",
    rare: "var(--info)",
    epic: "var(--violet)",
    mythic: "var(--warning)",
};

const unitLabel = (u) => (u === "hours" ? "hours" : u === "house" ? "house" : "games");

// A "choice" badge (HypeSquad) has no threshold — never print NaN.
const fmtUnit = (n, unit) =>
    n === null || n === undefined
        ? "—"
        : `${fmtNum(Number(n))} ${unitLabel(unit)}`;

// ── Building blocks ──────────────────────────────────────────────────────────

function Card({ children, style }) {
    return (
        <div className="card" style={style}>
            {children}
        </div>
    );
}

const capitalize = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const priceText = (v) => (v === null || v === undefined ? "" : String(v));
const priceValue = (s) => (s === "" ? null : Number(s));

// ── Badge pricing table ──────────────────────────────────────────────────────

function BadgeTable({ badgeKey, badge, drafts, setDraft, onSave, saving }) {
    const { canEdit } = usePageAccess("pricing");
    const dirty = useMemo(
        () =>
            badge.tiers.some((t) => {
                const d = drafts[t.key];
                if (!d) return false;
                return d.price !== priceText(t.price) || d.resellerPrice !== priceText(t.resellerPrice) || d.enabled !== t.enabled;
            }),
        [badge.tiers, drafts],
    );

    return (
        <Card style={{ marginBottom: 20, opacity: badge.supported ? 1 : 0.55 }}>
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    marginBottom: 16,
                    flexWrap: "wrap",
                }}
            >
                <div>
                    <div style={{ fontSize: 15, fontWeight: 600 }}>
                        {badge.label}
                        <span style={{ color: "var(--text-dim)", fontWeight: 400, marginLeft: 8, fontSize: 12 }}>
                            badge_id {badge.badgeId} ·{" "}
                            {badge.kind === "choice"
                                ? "pick an option · applies instantly"
                                : `${unitLabel(badge.unit)} · shows up in ~1 day`}
                        </span>
                    </div>
                    {!badge.supported && (
                        <div style={{ fontSize: 12, color: "var(--warning)", marginTop: 4 }}>
                            Not supported yet — the /science event stream is not reverse-engineered yet
                        </div>
                    )}
                </div>
                {canEdit && (
                    <button
                        type="button"
                        disabled={!dirty || saving || !badge.supported}
                        onClick={() => onSave(badgeKey)}
                        className={dirty && badge.supported ? "btn-primary" : "btn-ghost"}
                    >
                        {saving ? "Saving…" : dirty ? "Save changes" : "Saved"}
                    </button>
                )}
            </div>

            <DataTable
                flush
                minWidth={720}
                columns={[
                    "#",
                    "Tier / option",
                    "Threshold",
                    "Rarity",
                    { label: "Price (VND)", width: 150 },
                    { label: "Reseller price (VND)", width: 160 },
                    { label: "On sale", width: 70 },
                ]}
            >
                {badge.tiers.map((t, i) => {
                    const d = drafts[t.key] ?? { price: "", resellerPrice: "", enabled: false };
                    const priced = d.price !== "" && Number(d.price) > 0;
                    return (
                        <tr key={t.key}>
                            <td style={{ color: "var(--text-dim)" }}>{i + 1}</td>
                            <td>
                                <div style={{ fontWeight: 500 }}>{t.name}</div>
                                <div className="cell-sub">{t.key}</div>
                            </td>
                            <td style={{ color: "var(--text-muted)" }}>
                                {fmtUnit(t.threshold, badge.unit)}
                            </td>
                            <td>
                                <StatusBadge color={RARITY_COLOR[t.rarityName]}>{capitalize(t.rarityName)}</StatusBadge>
                            </td>
                            <td>
                                <input
                                    className="input"
                                    type="number"
                                    min="0"
                                    step="1000"
                                    placeholder="not set"
                                    value={d.price}
                                    disabled={!badge.supported}
                                    onChange={(e) =>
                                        setDraft(badgeKey, t.key, { price: e.target.value })
                                    }
                                    style={{ padding: "6px 8px", fontSize: 13 }}
                                />
                            </td>
                            <td>
                                <input
                                    className="input"
                                    type="number"
                                    min="0"
                                    step="1000"
                                    placeholder="regular price"
                                    title="What an active reseller pays. Empty = the regular price."
                                    value={d.resellerPrice}
                                    disabled={!badge.supported}
                                    onChange={(e) =>
                                        setDraft(badgeKey, t.key, { resellerPrice: e.target.value })
                                    }
                                    style={{ padding: "6px 8px", fontSize: 13 }}
                                />
                            </td>
                            <td>
                                <Toggle
                                    checked={d.enabled}
                                    disabled={!priced || !badge.supported}
                                    title={priced ? "" : "Set a price before selling"}
                                    onChange={(v) =>
                                        setDraft(badgeKey, t.key, { enabled: v })
                                    }
                                />
                            </td>
                        </tr>
                    );
                })}
            </DataTable>
        </Card>
    );
}

// ── Payment account (owner only) ──────────────────────────────────────────────
//
// Which bank account the auto systems' QR codes point to. The owner keeps a
// list of accounts here and ticks the active one; ArnTo-Auto reads the active
// account from /api/external/pricing. Empty = the bot falls back to the account
// in its .env. One active account applies to every auto system (Auto Quest,
// Auto Badge, Deco Gift, bot renew/upgrade).

const EMPTY_ACCOUNT = { label: "", bankCode: "", bankAccount: "", bankHolder: "" };

function PaymentAccountCard() {
    const [accounts, setAccounts] = useState([]);
    const [activeId, setActiveId] = useState(null);
    const [form, setForm] = useState(EMPTY_ACCOUNT);
    const [editingId, setEditingId] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [toast, setToast] = useState("");

    const hydrate = (data) => {
        setAccounts(data.accounts ?? []);
        setActiveId(data.activeId ?? null);
    };

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/payment-accounts");
            hydrate(data);
            setError("");
        } catch (err) {
            setError(err.response?.data?.error || err.message);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    useEffect(() => {
        if (!toast) return undefined;
        const id = setTimeout(() => setToast(""), 2500);
        return () => clearTimeout(id);
    }, [toast]);

    const run = async (fn, done) => {
        setBusy(true);
        setError("");
        try {
            hydrate(await fn());
            if (done) setToast(done);
        } catch (err) {
            setError(err.response?.data?.error || err.message);
        } finally {
            setBusy(false);
        }
    };

    const resetForm = () => {
        setForm(EMPTY_ACCOUNT);
        setEditingId(null);
    };

    const save = () =>
        run(async () => {
            const body = { ...form };
            const { data } = editingId
                ? await api.patch(`/payment-accounts/${editingId}`, body)
                : await api.post("/payment-accounts", body);
            resetForm();
            return data;
        }, editingId ? "Account updated" : "Account added");

    const activate = (id) =>
        run(async () => (await api.post(`/payment-accounts/${id}/activate`)).data, "Active account changed");

    const remove = (id) =>
        run(async () => (await api.delete(`/payment-accounts/${id}`)).data, "Account removed");

    const edit = (acc) => {
        setEditingId(acc.id);
        setForm({ label: acc.label ?? "", bankCode: acc.bankCode, bankAccount: acc.bankAccount, bankHolder: acc.bankHolder });
    };

    const canSave = form.bankCode.trim() && form.bankAccount.trim() && form.bankHolder.trim();

    return (
        <Card style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Payment account</div>
            <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 14 }}>
                The bank account every auto system&apos;s QR points to — Auto Quest, Auto Badge, Deco Gift and bot
                renew/upgrade. Tick the one to use; ArnTo-Auto reads it from /api/external/pricing (cached 60s, no bot
                restart). With no account here the bot falls back to the one in its .env. Make sure your VietQR
                confirmation channel receives this account&apos;s incoming alerts, or auto-confirm will not fire.
            </div>

            {error && (
                <div style={{ marginBottom: 12 }}>
                    <Notice tone="danger">{error}</Notice>
                </div>
            )}
            {toast && (
                <div style={{ marginBottom: 12 }}>
                    <Notice tone="success">{toast}</Notice>
                </div>
            )}

            {accounts.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 14 }}>
                    No accounts yet — the bot is using the account in its .env. Add one below to choose from the panel.
                </div>
            ) : (
                <DataTable
                    flush
                    minWidth={640}
                    columns={[
                        { label: "Active", width: 80 },
                        "Label",
                        "Bank",
                        "Account number",
                        "Holder",
                        { label: "", width: 140 },
                    ]}
                >
                    {accounts.map((a) => (
                        <tr key={a.id}>
                            <td>
                                {a.id === activeId ? (
                                    <StatusBadge color="var(--success)">Active</StatusBadge>
                                ) : (
                                    <button
                                        type="button"
                                        className="btn-ghost btn-sm"
                                        disabled={busy}
                                        onClick={() => activate(a.id)}
                                    >
                                        Use this
                                    </button>
                                )}
                            </td>
                            <td style={{ fontWeight: 500 }}>{a.label}</td>
                            <td style={{ color: "var(--text-muted)" }}>{a.bankCode}</td>
                            <td style={{ fontFamily: "var(--font-mono, monospace)" }}>{a.bankAccount}</td>
                            <td style={{ color: "var(--text-muted)" }}>{a.bankHolder}</td>
                            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => edit(a)}>
                                    Edit
                                </button>{" "}
                                <button
                                    type="button"
                                    className="btn-danger btn-sm"
                                    disabled={busy}
                                    onClick={() => remove(a.id)}
                                    title={a.id === activeId ? "This is the active account — the next one becomes active" : ""}
                                >
                                    Delete
                                </button>
                            </td>
                        </tr>
                    ))}
                </DataTable>
            )}

            <div style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>
                    {editingId ? "Edit account" : "Add an account"}
                </div>
                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                        gap: 14,
                        marginBottom: 14,
                    }}
                >
                    <Field label="Label" hint="Shown on the panel. Empty = the bank code.">
                        <input
                            className="input"
                            placeholder="e.g. TPBank main"
                            value={form.label}
                            onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                        />
                    </Field>
                    <Field label="Bank code" hint="VietQR code (MB, VCB, TPB…) or a 6-digit BIN.">
                        <input
                            className="input"
                            placeholder="TPB"
                            value={form.bankCode}
                            onChange={(e) => setForm((f) => ({ ...f, bankCode: e.target.value }))}
                        />
                    </Field>
                    <Field label="Account number">
                        <input
                            className="input"
                            placeholder="0123456789"
                            value={form.bankAccount}
                            onChange={(e) => setForm((f) => ({ ...f, bankAccount: e.target.value }))}
                        />
                    </Field>
                    <Field label="Account holder">
                        <input
                            className="input"
                            placeholder="NGUYEN VAN A"
                            value={form.bankHolder}
                            onChange={(e) => setForm((f) => ({ ...f, bankHolder: e.target.value }))}
                        />
                    </Field>
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                    <button type="button" className="btn-primary" disabled={!canSave || busy} onClick={save}>
                        {busy ? "Saving…" : editingId ? "Save changes" : "Add account"}
                    </button>
                    {editingId && (
                        <button type="button" className="btn-ghost" disabled={busy} onClick={resetForm}>
                            Cancel
                        </button>
                    )}
                </div>
            </div>
        </Card>
    );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function PricingPage() {
    const { canEdit } = usePageAccess("pricing");
    const { isOwner } = useAuth();
    const [pricing, setPricing] = useState(null);
    const [drafts, setDrafts] = useState({}); // { [badgeKey]: { [tierKey]: {price, resellerPrice, enabled} } }
    const [settings, setSettings] = useState(null);
    const [others, setOthers] = useState({
        questPricePerItem: "",
        questMonthlyPrice: "",
        questResellerPricePerItem: "",
        questResellerMonthlyPrice: "",
    });
    const [saving, setSaving] = useState("");
    const [error, setError] = useState("");
    const [toast, setToast] = useState("");

    const hydrate = useCallback((data) => {
        setPricing(data);
        const d = {};
        for (const [badgeKey, badge] of Object.entries(data.autoBadge.badges)) {
            d[badgeKey] = {};
            for (const t of badge.tiers) {
                d[badgeKey][t.key] = {
                    price: priceText(t.price),
                    resellerPrice: priceText(t.resellerPrice),
                    enabled: t.enabled,
                };
            }
        }
        setDrafts(d);
        setOthers({
            questPricePerItem: String(data.autoQuest.pricePerItem ?? ""),
            questMonthlyPrice: String(data.autoQuest.monthlyPrice ?? ""),
            questResellerPricePerItem: priceText(data.autoQuest.resellerPricePerItem),
            questResellerMonthlyPrice: priceText(data.autoQuest.resellerMonthlyPrice),
        });
        setSettings({
            enabled: data.autoBadge.enabled,
            overshoot: String(data.autoBadge.overshoot),
            forfeitOnWrongTier: data.autoBadge.forfeitOnWrongTier,
        });
    }, []);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/pricing");
            hydrate(data);
            setError("");
        } catch (err) {
            setError(err.response?.data?.error || err.message);
        }
    }, [hydrate]);

    useEffect(() => {
        load();
    }, [load]);

    useEffect(() => {
        if (!toast) return undefined;
        const id = setTimeout(() => setToast(""), 2500);
        return () => clearTimeout(id);
    }, [toast]);

    const setDraft = (badgeKey, tierKey, patch) =>
        setDrafts((prev) => ({
            ...prev,
            [badgeKey]: {
                ...prev[badgeKey],
                [tierKey]: { ...prev[badgeKey][tierKey], ...patch },
            },
        }));

    const saveBadge = async (badgeKey) => {
        setSaving(badgeKey);
        setError("");
        try {
            const tiers = {};
            for (const [tierKey, d] of Object.entries(drafts[badgeKey])) {
                tiers[tierKey] = {
                    price: priceValue(d.price),
                    resellerPrice: priceValue(d.resellerPrice),
                    enabled: d.enabled,
                };
            }
            const { data } = await api.post(`/pricing/badge/${badgeKey}/bulk`, { tiers });
            hydrate(data);
            setToast(`Saved the ${pricing.autoBadge.badges[badgeKey].label} prices`);
        } catch (err) {
            setError(err.response?.data?.error || err.message);
        } finally {
            setSaving("");
        }
    };

    const saveSettings = async () => {
        setSaving("settings");
        setError("");
        try {
            const { data } = await api.patch("/pricing/autoBadge", {
                enabled: settings.enabled,
                overshoot: Number(settings.overshoot),
                forfeitOnWrongTier: settings.forfeitOnWrongTier,
            });
            hydrate(data);
            setToast("Settings saved");
        } catch (err) {
            setError(err.response?.data?.error || err.message);
        } finally {
            setSaving("");
        }
    };

    const saveOthers = async () => {
        setSaving("others");
        setError("");
        try {
            const { data } = await api.patch("/pricing/autoQuest", {
                pricePerItem: Number(others.questPricePerItem),
                monthlyPrice: Number(others.questMonthlyPrice),
                resellerPricePerItem: priceValue(others.questResellerPricePerItem),
                resellerMonthlyPrice: priceValue(others.questResellerMonthlyPrice),
            });
            hydrate(data);
            setToast("Saved the other systems' prices");
        } catch (err) {
            setError(err.response?.data?.error || err.message);
        } finally {
            setSaving("");
        }
    };

    if (!pricing || !settings) {
        return (
            <div className="page" style={{ color: "var(--text-muted)" }}>
                {error ? <Notice tone="danger">{error}</Notice> : "Loading…"}
            </div>
        );
    }

    const sellable = Object.values(pricing.autoBadge.badges).reduce(
        (n, b) => n + b.tiers.filter((t) => t.enabled).length,
        0,
    );

    return (
        <div className="page fade-in" style={{ maxWidth: 1100 }}>
            <div style={{ marginBottom: 20 }}>
                <PageHeader
                    title="Pricing"
                    description="Flat prices per tier — each tier has one fixed price, whatever tier the buyer is on now. A reseller price, when set, is what an active reseller pays instead. Thresholds are Discord's numbers and cannot be changed here."
                />
            </div>

            {error && (
                <div style={{ marginBottom: 16 }}>
                    <Notice tone="danger">{error}</Notice>
                </div>
            )}
            {toast && (
                <div style={{ marginBottom: 16 }}>
                    <Notice tone="success">{toast}</Notice>
                </div>
            )}

            {/* Which account the auto systems receive money into — owner only. */}
            {isOwner && <PaymentAccountCard />}

            {/* View-only staff: every field and switch below is read-only. */}
            <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            {/* ── General settings ── */}
            <Card style={{ marginBottom: 20 }}>
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 16,
                        gap: 12,
                        flexWrap: "wrap",
                    }}
                >
                    <div>
                        <div style={{ fontSize: 15, fontWeight: 600 }}>Auto Badge</div>
                        <div style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 2 }}>
                            {sellable} tier(s) on sale
                        </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
                            {settings.enabled ? "Selling" : "Off"}
                        </span>
                        <Toggle
                            checked={settings.enabled}
                            onChange={(v) => setSettings((s) => ({ ...s, enabled: v }))}
                        />
                    </div>
                </div>

                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                        gap: 14,
                        marginBottom: 16,
                    }}
                >
                    <Field label="Overshoot multiplier" hint="Makes up for the ~94% credit rate of /science. 1.1 = send 10% extra.">
                        <input
                            type="number"
                            min="1"
                            step="0.05"
                            value={settings.overshoot}
                            onChange={(e) => setSettings((s) => ({ ...s, overshoot: e.target.value }))}
                            className="input"
                        />
                    </Field>
                    <Field label="Forfeit on an owned tier" hint="Checked after payment: if the account already reached the tier, the payment is kept.">
                        <div style={{ paddingTop: 4 }}>
                            <Toggle
                                checked={settings.forfeitOnWrongTier}
                                onChange={(v) =>
                                    setSettings((s) => ({ ...s, forfeitOnWrongTier: v }))
                                }
                            />
                        </div>
                    </Field>
                </div>

                {canEdit && (
                    <button
                        type="button"
                        onClick={saveSettings}
                        disabled={saving === "settings"}
                        className="btn-primary"
                    >
                        {saving === "settings" ? "Saving…" : "Save settings"}
                    </button>
                )}
            </Card>

            {/* ── Price table per badge ── */}
            {Object.entries(pricing.autoBadge.badges).map(([badgeKey, badge]) => (
                <BadgeTable
                    key={badgeKey}
                    badgeKey={badgeKey}
                    badge={badge}
                    drafts={drafts[badgeKey] ?? {}}
                    setDraft={setDraft}
                    onSave={saveBadge}
                    saving={saving === badgeKey}
                />
            ))}

            {/* ── Other auto systems ── */}
            <Card>
                <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Other systems</div>
                <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 14 }}>
                    ArnTo-Auto reads these prices from /api/external/pricing and caches them for 60 seconds. If the
                    panel is down the bot uses the cached prices, then the ones in .env — so a change here needs no
                    bot restart. Deco Gift prices, regular and reseller, are in the Decors page&apos;s price table.
                </div>
                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                        gap: 14,
                        marginBottom: 14,
                    }}
                >
                    <Field label="Auto Quest — per quest">
                        <input
                            type="number"
                            min="0"
                            step="500"
                            value={others.questPricePerItem}
                            onChange={(e) =>
                                setOthers((o) => ({ ...o, questPricePerItem: e.target.value }))
                            }
                            className="input"
                        />
                    </Field>
                    <Field label="Auto Quest — monthly plan">
                        <input
                            type="number"
                            min="0"
                            step="5000"
                            value={others.questMonthlyPrice}
                            onChange={(e) =>
                                setOthers((o) => ({ ...o, questMonthlyPrice: e.target.value }))
                            }
                            className="input"
                        />
                    </Field>
                    <Field label="Auto Quest — per quest, resellers" hint="Empty = resellers pay the regular price.">
                        <input
                            type="number"
                            min="0"
                            step="500"
                            placeholder="regular price"
                            value={others.questResellerPricePerItem}
                            onChange={(e) =>
                                setOthers((o) => ({ ...o, questResellerPricePerItem: e.target.value }))
                            }
                            className="input"
                        />
                    </Field>
                    <Field label="Auto Quest — monthly plan, resellers" hint="Empty = resellers pay the regular price.">
                        <input
                            type="number"
                            min="0"
                            step="5000"
                            placeholder="regular price"
                            value={others.questResellerMonthlyPrice}
                            onChange={(e) =>
                                setOthers((o) => ({ ...o, questResellerMonthlyPrice: e.target.value }))
                            }
                            className="input"
                        />
                    </Field>
                </div>

                {canEdit && (
                    <button
                        type="button"
                        onClick={saveOthers}
                        disabled={saving === "others"}
                        className="btn-primary"
                    >
                        {saving === "others" ? "Saving…" : "Save prices"}
                    </button>
                )}
            </Card>
            </fieldset>
        </div>
    );
}
