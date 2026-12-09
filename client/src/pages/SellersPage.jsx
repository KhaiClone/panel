import { useCallback, useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import api from "../api/client";
import { useAuth } from "../context/AuthContext";
import ConfirmModal from "../components/ConfirmModal";
import { DataTable, EmptyState, Field, Icon, Modal, Notice, PageHeader, StatusBadge, Toggle } from "../components/ui";

// ─────────────────────────────────────────────────────────────────────────────
//  Sellers — the people a ticket's product belongs to. Each has a Discord ID,
//  a name, an optional ticket category, and a bank account used for the
//  per-seller payment QR. Because a bank account is money, this is OWNER ONLY
//  (CLAUDE.md rule 30): the route is behind the owner authMiddleware and the
//  page refuses anyone who is not the owner. Products reference a seller as
//  their default (Products page); the Ticket Menus page shows the seller.
// ─────────────────────────────────────────────────────────────────────────────

const errMsg = (err, fallback) => err?.response?.data?.error || err?.message || fallback;

const emptySeller = { id: "", name: "", bank: { bankCode: "", account: "", holder: "" }, category: "", active: true };

/** The seller's bank account on one line, or "—" when nothing is filled in. */
const bankLine = (bank) => {
    const parts = [bank?.bankCode, bank?.account, bank?.holder].filter(Boolean);
    return parts.length ? parts.join(" · ") : null;
};

function SellerForm({ initial, isNew, onSave, saving }) {
    const [f, setF] = useState(initial);
    const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
    const setBank = (k) => (e) => setF((x) => ({ ...x, bank: { ...x.bank, [k]: e.target.value } }));
    return (
        <form
            onSubmit={(e) => {
                e.preventDefault();
                onSave(f);
            }}
            style={{ display: "flex", flexDirection: "column", gap: 14 }}
        >
            <div className="grid-1-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Name">
                    <input className="input" value={f.name} onChange={set("name")} maxLength={64} placeholder="KhaiDev" autoFocus={isNew} />
                </Field>
                <Field label="Discord ID" hint={isNew ? "The seller's Discord user ID — cannot change later" : "Fixed"}>
                    <input className="input mono" value={f.id} onChange={set("id")} maxLength={20} placeholder="123456789012345678" disabled={!isNew} required />
                </Field>
                <Field label="Ticket category" hint="Empty: the service's own category is used">
                    <input className="input mono" value={f.category} onChange={set("category")} maxLength={20} placeholder="1397481540799168522" />
                </Field>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--border)", paddingTop: 14 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>Bank account</div>
                <div style={{ fontSize: 12, color: "var(--text-dim)" }}>Where this seller's payment QR points. Leave empty to fill in later.</div>
                <div className="grid-1-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                    <Field label="Bank code" hint="Letters and digits only">
                        <input className="input mono" value={f.bank.bankCode} onChange={setBank("bankCode")} maxLength={20} placeholder="VCB" />
                    </Field>
                    <Field label="Account number" hint="Letters and digits only">
                        <input className="input mono" value={f.bank.account} onChange={setBank("account")} maxLength={32} placeholder="0123456789" />
                    </Field>
                    <Field label="Account holder">
                        <input className="input" value={f.bank.holder} onChange={setBank("holder")} maxLength={64} placeholder="NGUYEN VAN A" />
                    </Field>
                </div>
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                <Toggle checked={f.active} onChange={set("active")} /> Active
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button type="submit" className="btn-primary" disabled={saving}>
                    {saving ? "Saving…" : isNew ? "Add seller" : "Save"}
                </button>
            </div>
        </form>
    );
}

export default function SellersPage() {
    const { isOwner } = useAuth();
    const [sellers, setSellers] = useState(null);
    const [products, setProducts] = useState([]);
    const [error, setError] = useState("");
    const [modal, setModal] = useState(null); // { item? }
    const [saving, setSaving] = useState(false);
    const [confirm, setConfirm] = useState(null);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/sellers");
            setSellers(data.sellers || []);
            setProducts(data.products || []);
            setError("");
        } catch (err) {
            setError(errMsg(err, "Could not load the sellers"));
        }
    }, []);

    useEffect(() => {
        if (isOwner) load();
    }, [isOwner, load]);

    // Owner only — a seller's bank account is money (rule 30). Staff never get here.
    if (!isOwner) return <Navigate to="/" replace />;

    const run = async (fn, { close = true } = {}) => {
        setSaving(true);
        try {
            await fn();
            await load();
            if (close) setModal(null);
        } catch (err) {
            alert(errMsg(err, "Could not save"));
        } finally {
            setSaving(false);
        }
    };

    const productCount = (id) => products.filter((p) => p.sellerId === id).length;

    const saveSeller = (f) =>
        run(() => {
            const body = { name: f.name, bank: f.bank, category: f.category, active: f.active };
            return modal.item ? api.put(`/sellers/${modal.item.id}`, body) : api.post("/sellers", { ...body, id: f.id.trim() });
        });

    const askDelete = (s) => {
        const n = productCount(s.id);
        setConfirm({
            title: `Delete "${s.name || s.id}"?`,
            message: n
                ? `${n} product(s) use this seller — they keep the raw ID until you give them another seller on the Products page.`
                : "This removes the seller. Products can no longer pick it.",
            confirmText: "Delete",
            run: () => api.delete(`/sellers/${s.id}`),
        });
    };

    return (
        <div className="fade-in page" style={{ maxWidth: 1100, display: "flex", flexDirection: "column", gap: 18 }}>
            <PageHeader
                title="Sellers"
                description="The people a product belongs to — their ticket category and the bank account the payment QR points to."
                actions={
                    <button className="btn-primary" disabled={!sellers} onClick={() => setModal({})}>
                        <Icon name="plus" /> New seller
                    </button>
                }
            />

            {error && <Notice tone="danger">{error}</Notice>}

            {!sellers ? (
                <p style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading…</p>
            ) : !sellers.length ? (
                <EmptyState
                    icon="banknote"
                    title="No sellers yet"
                    description="Add a seller so products can point payments at the right bank account."
                    action={<button className="btn-primary" onClick={() => setModal({})}><Icon name="plus" /> New seller</button>}
                />
            ) : (
                <div className="card" style={{ padding: 0 }}>
                    <DataTable flush columns={["Seller", "Discord ID", "Bank account", "Category", "Products", "Active", ""]}>
                        {sellers.map((s) => {
                            const bank = bankLine(s.bank);
                            const n = productCount(s.id);
                            return (
                                <tr key={s.id} style={{ opacity: s.active ? 1 : 0.6 }}>
                                    <td style={{ fontWeight: 500, minWidth: 140 }}>{s.name || <span style={{ color: "var(--text-dim)" }}>—</span>}</td>
                                    <td className="mono" style={{ fontSize: 12 }}>{s.id}</td>
                                    <td style={{ fontSize: 12 }}>
                                        {bank ? <span className="mono">{bank}</span> : <span style={{ color: "var(--text-dim)" }}>—</span>}
                                    </td>
                                    <td className="mono" style={{ fontSize: 12 }}>{s.category || <span style={{ color: "var(--text-dim)" }}>—</span>}</td>
                                    <td>{n ? n : <span style={{ color: "var(--text-dim)" }}>—</span>}</td>
                                    <td>
                                        <StatusBadge tone={s.active ? "success" : "neutral"}>{s.active ? "Active" : "Off"}</StatusBadge>
                                    </td>
                                    <td className="actions">
                                        <button type="button" className="btn-ghost btn-icon btn-sm" title="Edit" style={{ border: "none" }} onClick={() => setModal({ item: s })}>
                                            <Icon name="pencil" size={14} />
                                        </button>
                                        <button type="button" className="btn-ghost btn-icon btn-sm is-danger" title="Delete" style={{ border: "none" }} onClick={() => askDelete(s)}>
                                            <Icon name="trash" size={14} />
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                    </DataTable>
                </div>
            )}

            {modal && (
                <Modal title={modal.item ? `Edit "${modal.item.name || modal.item.id}"` : "New seller"} onClose={() => setModal(null)} width={620}>
                    <SellerForm
                        initial={modal.item ? { ...emptySeller, ...modal.item, bank: { ...emptySeller.bank, ...(modal.item.bank || {}) } } : emptySeller}
                        isNew={!modal.item}
                        onSave={saveSeller}
                        saving={saving}
                    />
                </Modal>
            )}

            {confirm && (
                <ConfirmModal
                    title={confirm.title}
                    message={confirm.message}
                    confirmText={confirm.confirmText}
                    onConfirm={() => {
                        const c = confirm;
                        setConfirm(null);
                        run(c.run, { close: false });
                    }}
                    onCancel={() => setConfirm(null)}
                />
            )}
        </div>
    );
}
