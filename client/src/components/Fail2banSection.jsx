// ─────────────────────────────────────────────────────────────────────────────
//  fail2ban on one node: the agent's jail that blocks, at the firewall, an
//  address the nginx rate limits keep refusing — who is blocked now, and Unban.
//  The agent writes the jail itself (agent/services/fail2ban.js); this only
//  reads it (server/services/nodeFail2ban.js). Owner only, like the whole page.
// ─────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback } from "react";
import api from "../api/client";
import { DataTable, Icon, Notice, StatusBadge } from "./ui";
import { fmtNum } from "../utils/format";

const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" }) : "—");

const UNIT = { s: "second", m: "minute", h: "hour", d: "day" };
/** "1h" → "1 hour", "30m" → "30 minutes"; anything else as it is. */
const span = (v) => {
    const m = /^(\d+)([smhd])$/.exec(String(v ?? ""));
    if (!m) return String(v ?? "—");
    const n = Number(m[1]);
    return `${n} ${UNIT[m[2]]}${n === 1 ? "" : "s"}`;
};

const DIM = { fontSize: 13, color: "var(--text-muted)", margin: 0 };

/** Remount it (key={nodeId}) to switch nodes. */
export default function Fail2banSection({ nodeId }) {
    const [info, setInfo] = useState(null);
    const [error, setError] = useState("");
    const [busyIp, setBusyIp] = useState(null);
    const [msg, setMsg] = useState(null); // { tone, text }

    const url = `/nodes/${nodeId}/fail2ban`;

    const load = useCallback(() => {
        api.get(url)
            .then((r) => { setInfo(r.data); setError(""); })
            .catch((err) => setError(err.response?.data?.error || "Failed to load fail2ban status"));
    }, [url]);
    useEffect(() => { load(); }, [load]);

    const unban = async (ip) => {
        setBusyIp(ip); setMsg(null);
        try {
            const { data } = await api.post(`${url}/unban`, { ip });
            setMsg({ tone: "success", text: data.unbanned ? `${ip} can reach this node again.` : `${ip} was not blocked.` });
            load();
        } catch (err) {
            setMsg({ tone: "danger", text: err.response?.data?.error || "Unban failed" });
        } finally {
            setBusyIp(null);
        }
    };

    if (info === null) {
        if (!error) return <div style={{ padding: "8px 0", textAlign: "center", color: "var(--text-dim)", fontSize: 13 }}>Loading…</div>;
        return (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
                <Notice tone="danger">{error}</Notice>
                <button onClick={load} className="btn-ghost btn-sm">Try again</button>
            </div>
        );
    }

    if (!info.supported) {
        return <p style={DIM}>This node's agent is older than 1.17.0 — update the agent to see blocked addresses here.</p>;
    }

    if (!info.installed) {
        return (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <p style={DIM}>
                    fail2ban is not installed on this node: addresses the rate limits keep refusing get a 429
                    every time, but are never blocked. To block them, install it on the VPS:
                </p>
                <code className="mono" style={{ fontSize: 12, padding: "6px 10px", background: "var(--bg-input)", borderRadius: 6, alignSelf: "flex-start" }}>
                    sudo apt-get install -y fail2ban
                </code>
                <p style={{ ...DIM, fontSize: 12, color: "var(--text-dim)" }}>
                    The agent adds its jail within 10 minutes. An agent not running as root also needs
                    fail2ban-client in its sudoers entry — re-running setup-agent.sh adds it.
                </p>
            </div>
        );
    }

    const p = info.policy || {};
    const c = info.counters || {};
    const banned = info.banned || [];
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <StatusBadge tone={info.active ? "success" : "warning"}>
                    {info.active ? "Jail running" : info.running ? "Jail not loaded" : "fail2ban stopped"}
                </StatusBadge>
                {info.active && (
                    <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
                        Blocked now <b>{fmtNum(c.currentlyBanned)}</b> · blocked in total <b>{fmtNum(c.totalBanned)}</b> · refusals counting <b>{fmtNum(c.currentlyFailed)}</b>
                    </span>
                )}
                <button onClick={load} className="btn-ghost btn-sm" style={{ marginLeft: "auto" }}>
                    <Icon name="refresh" size={14} /> Refresh
                </button>
            </div>

            <p style={{ ...DIM, fontSize: 12, color: "var(--text-dim)" }}>
                An address the rate limits refuse {fmtNum(p.maxretry)} times within {span(p.findtime)} is blocked from
                ports 80/443 for {span(p.bantime)} — longer each time it comes back, up to {span(p.maxtime)}. SSH and the
                agent port are never blocked; nodes and the WireGuard overlay are never counted.
            </p>

            {info.error && <Notice tone="warning">{info.error}</Notice>}
            {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

            {info.active && (
                banned.length ? (
                    <DataTable columns={["Address", "Blocked at", "Until", { label: "", align: "right" }]}>
                        {banned.map((b) => (
                            <tr key={b.ip}>
                                <td className="mono" style={{ fontSize: 12 }}>{b.ip}</td>
                                <td className="nowrap muted" style={{ fontSize: 12 }}>{fmtDate(b.at)}</td>
                                <td className="nowrap muted" style={{ fontSize: 12 }}>{b.until ? fmtDate(b.until) : "—"}</td>
                                <td className="actions">
                                    <button className="btn-ghost btn-sm" disabled={busyIp !== null} onClick={() => unban(b.ip)}>
                                        {busyIp === b.ip ? "Unbanning…" : "Unban"}
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </DataTable>
                ) : (
                    <p style={{ ...DIM, color: "var(--text-dim)" }}>No address is blocked right now.</p>
                )
            )}
        </div>
    );
}
