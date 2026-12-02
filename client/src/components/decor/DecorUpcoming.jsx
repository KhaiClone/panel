import { useCallback, useEffect, useState } from "react";
import api from "../../api/client";
import { usePageAccess } from "../../context/AuthContext";
import { EmptyState, Icon, Notice } from "../ui";
import { fmtNum, money } from "../../utils/format";
import DecorPreview from "./DecorPreview";
import DecorExportModal from "./DecorExportModal";

// ─────────────────────────────────────────────────────────────────────────────
//  Decors → Upcoming: what Discord has put in a shop theme but not opened yet
//  (server/services/decorUpcoming.js; the decor bot reads it from Discord's
//  storefront). A theme shows on the decor site by itself while it is new;
//  the owner may show / hide it and set the day its first door opens — door N
//  then opens N days later (Vietnam dates). Prices are Discord's own.
// ─────────────────────────────────────────────────────────────────────────────

const TYPE_INFO = {
    0: { label: "Avatar Deco", color: "avatar" },
    1: { label: "Profile Effect", color: "profile" },
    2: { label: "Nameplate", color: "nameplate" },
    3: { label: "Frame", color: "frame" },
    1000: { label: "Bundle", color: "bundle" },
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const errText = (err, fallback) => err.response?.data?.error || err.response?.data?.message || fallback;
/** "2026-12-03" → "Dec 3" */
const monthDay = (day) => (day ? `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}` : "");
const vnToday = () => new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
const opened = (item) => item.open || (item.opensOn && item.opensOn <= vnToday());

const ago = (ms) => {
    if (!ms) return "never";
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} day(s) ago`;
};

function DateBadge({ item }) {
    const text = item.opensOn ? `${opened(item) ? "Opened" : "Opens"} ${monthDay(item.opensOn)}` : item.open ? "Open now" : "Date not set";
    return <span className={`dc-badge${opened(item) ? " dc-up-open" : ""}`} title={item.opensOn ? `Vietnam date ${item.opensOn}` : "Set the theme's first day to date the doors"}>{text}</span>;
}

function UpcomingCard({ item }) {
    const t = TYPE_INFO[item.type] || { label: String(item.type), color: "avatar" };
    return (
        <div className="dc-card dc-up-card" title={item.label || undefined}>
            <div className="dc-card-media">
                <DecorPreview decor={item} card />
            </div>
            <div className="dc-card-tags">
                <span className={`dc-badge dc-badge-${t.color}`}>{t.label}</span>
                <DateBadge item={item} />
            </div>
            <div className="dc-card-info">
                <h3 className="dc-card-name">{item.name}</h3>
                <div className="dc-card-price">Discord <b>{money(item.prices?.discord)}</b></div>
                <div className="dc-card-price">Nitro <b className="dc-up-nitro">{money(item.prices?.discordNitro)}</b></div>
            </div>
        </div>
    );
}

/** Show on the decor site: Auto (new theme) / Show / Hide. */
function ShowSelect({ theme, disabled, onChange }) {
    const value = theme.show === null ? "auto" : theme.show ? "show" : "hide";
    return (
        <select
            className="input dc-bulk"
            style={{ marginLeft: 0 }}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange({ show: e.target.value === "auto" ? null : e.target.value === "show" })}
            title="Whether the decor site's upcoming section shows this theme"
        >
            <option value="auto">Auto — {theme.auto ? "shown (new theme)" : "hidden (old theme)"}</option>
            <option value="show">Always show</option>
            <option value="hide">Hide</option>
        </select>
    );
}

function FirstDay({ theme, disabled, onChange }) {
    const [value, setValue] = useState(theme.firstDay || "");
    useEffect(() => setValue(theme.firstDay || ""), [theme.firstDay]);
    const save = (v) => v !== (theme.firstDay || "") && onChange({ firstDay: v || null });
    return (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span>First door opens</span>
            <input
                type="date"
                className="input"
                style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
                value={value}
                disabled={disabled}
                onChange={(e) => setValue(e.target.value)}
                onBlur={() => save(value)}
                onKeyDown={(e) => e.key === "Enter" && save(value)}
                title="Vietnam date. Door N opens N days later, in Discord's door order."
            />
            {!disabled && theme.suggestedFirstDay && theme.suggestedFirstDay !== theme.firstDay && (
                <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => onChange({ firstDay: theme.suggestedFirstDay })}
                    title={`${theme.opened} door(s) open now: if one opens each day, the first opened on ${theme.suggestedFirstDay}`}
                >
                    Use {monthDay(theme.suggestedFirstDay)}
                </button>
            )}
        </span>
    );
}

export default function DecorUpcoming() {
    const { canEdit } = usePageAccess("decors");
    const [state, setState] = useState({ loading: true, error: "", data: null });
    const [busy, setBusy] = useState(false);
    const [savingTheme, setSavingTheme] = useState(null);
    const [exporting, setExporting] = useState(null);
    const [notice, setNotice] = useState(null); // { ok, text }

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/decors/upcoming");
            setState({ loading: false, error: "", data });
        } catch (err) {
            setState((s) => ({ ...s, loading: false, error: errText(err, "Could not load the upcoming decor") }));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const themes = state.data?.themes || [];
    const shown = themes.filter((t) => t.shown);
    const hidden = themes.filter((t) => !t.shown);

    const refresh = async () => {
        setBusy(true);
        setNotice(null);
        try {
            const { data } = await api.post("/decors/upcoming/refresh", {}, { timeout: 180_000 });
            setState({ loading: false, error: "", data });
            setNotice({ ok: true, text: data.last?.message || "Refreshed" });
        } catch (err) {
            setNotice({ ok: false, text: errText(err, "Could not refresh") });
            load();
        } finally {
            setBusy(false);
        }
    };

    const saveTheme = async (theme, patch) => {
        setSavingTheme(theme.sku_id);
        try {
            const { data } = await api.put(`/decors/upcoming/themes/${theme.sku_id}`, patch);
            setState((s) => ({ ...s, data: { ...s.data, themes: s.data.themes.map((t) => (t.sku_id === data.sku_id ? data : t)) } }));
        } catch (err) {
            setNotice({ ok: false, text: errText(err, "Could not save") });
        } finally {
            setSavingTheme(null);
        }
    };

    const exportTheme = (theme) =>
        setExporting({
            key: `upcoming:${theme.sku_id}`,
            cat: { name: theme.name, banner: theme.banner },
            items: theme.items,
            fileName: `upcoming-${theme.sku_id}`,
            intro: "This theme's upcoming decor drawn like the decor site, with Discord's own prices (regular and Nitro) and each door's opening date.",
        });
    const saleOf = useCallback(
        (d) => ({ on: true, discord: true, from: d.prices?.discord || 0, nitro: d.prices?.discordNitro || 0, opensOn: d.opensOn || null, open: !!d.open }),
        [],
    );

    const data = state.data;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div className="dc-toolbar">
                <div className="dc-toolbar-row">
                    <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", flex: "1 1 360px", lineHeight: 1.6 }}>
                        Decor Discord has put in a shop theme but not opened yet, read by the decor bot from Discord&apos;s shop. A theme shows in the decor site&apos;s
                        upcoming section by itself while it is new (made by Discord in the last {data?.newDays ?? 60} days) and still has a locked door; opened
                        doors stay until the whole theme is open. Prices are Discord&apos;s own. The list changes only when you press Refresh.
                    </p>
                    <span style={{ fontSize: 12, color: "var(--text-dim)" }}>Fetched {ago(data?.fetchedAt)}</span>
                    {canEdit && (
                        <button type="button" className="btn-primary btn-sm" onClick={refresh} disabled={busy || (data && !data.canRefresh)} title={data && !data.canRefresh ? "The decor bot does not answer decor.upcoming yet — update ArnTo-assistant" : "Ask the decor bot now — nothing asks it by itself"}>
                            <Icon name="refresh" size={12} /> {busy ? "Refreshing…" : "Refresh"}
                        </button>
                    )}
                </div>
            </div>

            {state.error && <Notice tone="danger">{state.error}</Notice>}
            {data && !data.canRefresh && (
                <Notice tone="warning">The decor bot has not announced <code>decor.upcoming</code> yet — update ArnTo-assistant, then press Refresh.</Notice>
            )}
            {data?.last?.ok === false && <Notice tone="danger">Last refresh failed: {data.last.message}</Notice>}
            {notice && <Notice tone={notice.ok ? "success" : "danger"}>{notice.text}</Notice>}

            {state.loading ? (
                <div style={{ padding: 40, textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>Loading upcoming decor…</div>
            ) : !themes.length ? (
                <EmptyState icon="decors" title="No upcoming decor" description={data?.fetchedAt ? "No shop theme has a locked door right now." : "Not fetched yet."} />
            ) : (
                <div className="dc-sections">
                    {!shown.length && <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>No theme is shown on the decor site — every theme with a locked door is old or hidden (list below).</p>}
                    {shown.map((theme) => (
                        <section key={theme.sku_id}>
                            {theme.banner ? (
                                <div className="dc-banner">
                                    <picture>
                                        {theme.mobileBanner && <source media="(max-width: 640px)" srcSet={theme.mobileBanner} />}
                                        <img src={theme.banner} alt={theme.name} loading="lazy" />
                                    </picture>
                                </div>
                            ) : (
                                <div className="dc-section-title"><h2>{theme.name}</h2></div>
                            )}
                            <div className="dc-section-bar">
                                <strong>{theme.name}</strong>
                                <span>{fmtNum(theme.opened)} / {fmtNum(theme.doors)} doors open · {fmtNum(theme.items.length)} decor</span>
                                <span style={{ flex: 1 }} />
                                {canEdit ? (
                                    <>
                                        <FirstDay theme={theme} disabled={savingTheme === theme.sku_id} onChange={(p) => saveTheme(theme, p)} />
                                        <ShowSelect theme={theme} disabled={savingTheme === theme.sku_id} onChange={(p) => saveTheme(theme, p)} />
                                    </>
                                ) : (
                                    <span>{theme.firstDay ? `First door ${monthDay(theme.firstDay)}` : "Dates not set"}</span>
                                )}
                                <button type="button" className="btn-ghost btn-sm" onClick={() => exportTheme(theme)} title="A sharp picture of this theme's upcoming decor — to post on Discord">
                                    <Icon name="image" size={12} /> Export image
                                </button>
                            </div>
                            <div className="dc-grid">
                                {theme.items.map((item) => <UpcomingCard key={item.sku_id} item={item} />)}
                            </div>
                        </section>
                    ))}

                    {hidden.length > 0 && (
                        <section>
                            <div className="dc-section-bar">
                                <strong>Not shown on the decor site</strong>
                                <span>· themes with a locked door that are old or hidden</span>
                            </div>
                            <div className="dc-up-hidden">
                                {hidden.map((theme) => (
                                    <div key={theme.sku_id} className="dc-up-row">
                                        <strong>{theme.name}</strong>
                                        <span>made {theme.createdOn ? monthDay(theme.createdOn) + " " + theme.createdOn.slice(0, 4) : "—"}</span>
                                        <span>· {fmtNum(theme.opened)} / {fmtNum(theme.doors)} doors open</span>
                                        <span>· locked: {theme.items.filter((i) => !i.open).map((i) => i.name).slice(0, 4).join(", ")}{theme.items.filter((i) => !i.open).length > 4 ? "…" : ""}</span>
                                        <span style={{ flex: 1 }} />
                                        {canEdit && <ShowSelect theme={theme} disabled={savingTheme === theme.sku_id} onChange={(p) => saveTheme(theme, p)} />}
                                    </div>
                                ))}
                            </div>
                        </section>
                    )}
                </div>
            )}

            {exporting && <DecorExportModal section={exporting} saleOf={saleOf} onClose={() => setExporting(null)} />}
        </div>
    );
}
