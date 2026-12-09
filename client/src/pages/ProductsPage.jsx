import { useCallback, useEffect, useState } from "react";
import api from "../api/client";
import { usePageAccess } from "../context/AuthContext";
import ConfirmModal from "../components/ConfirmModal";
import { DataTable, EmptyState, Field, Icon, Modal, Notice, PageHeader, SearchInput, Toggle } from "../components/ui";

// ─────────────────────────────────────────────────────────────────────────────
//  Products — what a customer picks after a service in an ArnTo-Shop ticket. A
//  product has a name, emoji, description, a default seller (from the Sellers
//  page), a channel-name suffix, and the services it belongs to. This is where
//  products are created and edited; the Ticket Menus page only arranges them
//  into services. A staff page (key "products"); the logic lives in
//  server/services/ticketMenuService.js.
// ─────────────────────────────────────────────────────────────────────────────

const errMsg = (err, fallback) => err?.response?.data?.error || err?.message || fallback;

const emptyProduct = { name: "", description: "", emoji: "", sellerId: "", suffix: "", services: [], enabled: true };

/** A Unicode emoji as it is, a server emoji from Discord's CDN. */
function Emoji({ value, size = 18 }) {
    if (!value) return <span style={{ width: size, display: "inline-block" }} />;
    const m = /^<(a?):\w+:(\d+)>$/.exec(value);
    if (m) return <img src={`https://cdn.discordapp.com/emojis/${m[2]}.${m[1] ? "gif" : "webp"}?size=48`} width={size} height={size} alt="" style={{ flexShrink: 0 }} />;
    return <span style={{ fontSize: size - 2, lineHeight: 1, flexShrink: 0 }}>{value}</span>;
}

function ProductForm({ initial, isNew, services, sellers, onSave, saving }) {
    const [f, setF] = useState(initial);
    const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
    const known = sellers.some((s) => s.id === f.sellerId);
    const [customSeller, setCustomSeller] = useState(!!f.sellerId && !known);
    const toggleService = (key) => setF((x) => ({ ...x, services: x.services.includes(key) ? x.services.filter((k) => k !== key) : [...x.services, key] }));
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
                    <input className="input" value={f.name} onChange={set("name")} maxLength={100} placeholder="Nitro Boost 1 month" autoFocus={isNew} required />
                </Field>
                <Field label="Emoji" hint="A Unicode emoji, or a server emoji: <:name:id>">
                    <input className="input mono" value={f.emoji} onChange={set("emoji")} placeholder="🛒" />
                </Field>
                <Field label="Default seller" hint="Pinged in the ticket; their category is used unless the service has one">
                    {customSeller ? (
                        <input className="input mono" value={f.sellerId} onChange={set("sellerId")} placeholder="Discord ID" />
                    ) : (
                        <select
                            className="input"
                            value={f.sellerId}
                            onChange={(e) => (e.target.value === "__custom" ? (setCustomSeller(true), setF((x) => ({ ...x, sellerId: "" }))) : set("sellerId")(e))}
                        >
                            <option value="">— nobody (staff only) —</option>
                            {sellers.map((s) => (
                                <option key={s.id} value={s.id}>
                                    {s.name || s.id}
                                </option>
                            ))}
                            <option value="__custom">Another Discord ID…</option>
                        </select>
                    )}
                </Field>
                <Field label="Channel name suffix" hint="ticket-123-<suffix>; empty: from the name">
                    <input className="input mono" value={f.suffix} onChange={set("suffix")} maxLength={40} placeholder="nitro-1m" />
                </Field>
            </div>
            <Field label="Description (under the name in the menu)">
                <input className="input" value={f.description} onChange={set("description")} maxLength={100} />
            </Field>
            <Field label="In the menus of">
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {services.map((s) => (
                        <label key={s.key} className="card" style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", fontSize: 13, cursor: "pointer" }}>
                            <input type="checkbox" checked={f.services.includes(s.key)} onChange={() => toggleService(s.key)} />
                            <Emoji value={s.emoji} size={16} /> {s.label}
                        </label>
                    ))}
                    {!services.length && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>No services yet — add them on the Ticket Menus page.</span>}
                </div>
            </Field>
            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                <Toggle checked={f.enabled} onChange={set("enabled")} /> Shown in the menus
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button type="submit" className="btn-primary" disabled={saving}>
                    {saving ? "Saving…" : isNew ? "Add product" : "Save"}
                </button>
            </div>
        </form>
    );
}

export default function ProductsPage() {
    const { canEdit } = usePageAccess("products");
    const [data, setData] = useState(null);
    const [error, setError] = useState("");
    const [query, setQuery] = useState("");
    const [modal, setModal] = useState(null); // { item? }
    const [saving, setSaving] = useState(false);
    const [confirm, setConfirm] = useState(null);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/products");
            setData(data);
            setError("");
        } catch (err) {
            setError(errMsg(err, "Could not load the products"));
        }
    }, []);

    useEffect(() => {
        load();
        const t = setInterval(load, 20_000);
        return () => clearInterval(t);
    }, [load]);

    const services = data?.services || [];
    const sellers = data?.sellers || [];
    const products = data?.products || [];

    const sellerName = (id) => sellers.find((s) => s.id === id)?.name || id;
    const serviceLabel = (key) => services.find((s) => s.key === key)?.label || key;

    const q = query.trim().toLowerCase();
    const rows = q ? products.filter((p) => `${p.name} ${p.description} ${p.suffix}`.toLowerCase().includes(q)) : products;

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

    const saveProduct = (f) => run(() => (modal.item ? api.put(`/products/${modal.item.id}`, f) : api.post("/products", f)));
    const toggleProduct = (p, enabled) => run(() => api.put(`/products/${p.id}`, { enabled }), { close: false });
    const askDelete = (p) =>
        setConfirm({
            title: `Delete "${p.name}"?`,
            message: "It leaves every menu. Tickets already opened keep their channel name.",
            confirmText: "Delete",
            run: () => api.delete(`/products/${p.id}`),
        });

    return (
        <div className="fade-in page" style={{ maxWidth: 1200, display: "flex", flexDirection: "column", gap: 18 }}>
            <PageHeader
                title="Products"
                description="What a customer picks after a service in a new ticket. Arrange them into services on the Ticket Menus page."
                actions={canEdit && (
                    <button className="btn-primary" disabled={!data} onClick={() => setModal({})}>
                        <Icon name="plus" /> New product
                    </button>
                )}
            />

            {error && <Notice tone="danger">{error}</Notice>}

            {!data ? (
                <p style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading…</p>
            ) : !products.length ? (
                <EmptyState
                    icon="tag"
                    title="No products yet"
                    description="Add a product, then put it in a service on the Ticket Menus page."
                    action={canEdit && <button className="btn-primary" onClick={() => setModal({})}><Icon name="plus" /> New product</button>}
                />
            ) : (
                <>
                    <SearchInput value={query} onChange={setQuery} placeholder="Search products…" style={{ maxWidth: 320 }} />
                    <div className="card" style={{ padding: 0 }}>
                        <DataTable flush columns={["Product", "Seller", "Channel", "Menus", "Shown", ...(canEdit ? [""] : [])]}>
                            {rows.map((p) => (
                                <tr key={p.id} style={{ opacity: p.enabled ? 1 : 0.55 }}>
                                    <td style={{ minWidth: 200 }}>
                                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                            <Emoji value={p.emoji} />
                                            <div style={{ minWidth: 0 }}>
                                                <div style={{ fontWeight: 500 }}>{p.name}</div>
                                                {p.description && <div className="cell-sub">{p.description}</div>}
                                            </div>
                                        </div>
                                    </td>
                                    <td className="nowrap">{p.sellerId ? sellerName(p.sellerId) : <span style={{ color: "var(--text-dim)" }}>—</span>}</td>
                                    <td className="mono" style={{ fontSize: 12 }}>{p.suffix}</td>
                                    <td style={{ fontSize: 12 }}>
                                        {p.services.length ? p.services.map(serviceLabel).join(", ") : <span style={{ color: "var(--warning)" }}>none</span>}
                                    </td>
                                    <td>
                                        <Toggle checked={p.enabled} disabled={!canEdit} onChange={(v) => toggleProduct(p, v)} />
                                    </td>
                                    {canEdit && (
                                        <td className="actions">
                                            <button type="button" className="btn-ghost btn-icon btn-sm" title="Edit" style={{ border: "none" }} onClick={() => setModal({ item: p })}>
                                                <Icon name="pencil" size={14} />
                                            </button>
                                            <button type="button" className="btn-ghost btn-icon btn-sm is-danger" title="Delete" style={{ border: "none" }} onClick={() => askDelete(p)}>
                                                <Icon name="trash" size={14} />
                                            </button>
                                        </td>
                                    )}
                                </tr>
                            ))}
                            {!rows.length && (
                                <tr>
                                    <td colSpan={canEdit ? 6 : 5}>
                                        <EmptyState compact icon="search" title="No products match" />
                                    </td>
                                </tr>
                            )}
                        </DataTable>
                    </div>
                </>
            )}

            {modal && (
                <Modal title={modal.item ? `Edit "${modal.item.name}"` : "New product"} onClose={() => setModal(null)}>
                    <ProductForm
                        initial={modal.item ? { ...emptyProduct, ...modal.item } : emptyProduct}
                        isNew={!modal.item}
                        services={services}
                        sellers={sellers}
                        onSave={saveProduct}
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
