// Bot token check: is a Discord bot token alive, whose bot it is, what its
// application allows, and which servers it is in. The panel asks Discord
// (POST /api/tools/bot-token/check) and keeps nothing.
import { useState } from "react";
import { Link } from "react-router-dom";
import api from "../../api/client";
import { DataTable, EmptyState, Icon, Notice, StatusBadge } from "../../components/ui";
import { fmtNum } from "../../utils/format";
import CopyButton from "./CopyButton";

const CAPTION = { fontSize: 12, fontWeight: 500, color: "var(--text-muted)", margin: "0 0 4px 0" };
const VALUE = { fontSize: 13, color: "var(--text)", margin: 0, overflowWrap: "anywhere" };

const INTENTS = [
    ["presence", "Presence"],
    ["members", "Server Members"],
    ["messageContent", "Message Content"],
];

const inviteLink = (id) => `/tools/bot-invite?id=${id}`;

function Fact({ label, children }) {
    return (
        <div style={{ minWidth: 0 }}>
            <p style={CAPTION}>{label}</p>
            <div style={VALUE}>{children}</div>
        </div>
    );
}

function Avatar({ src, size = 48, round = true }) {
    return src ? (
        <img src={src} alt="" width={size} height={size}
            style={{ width: size, height: size, borderRadius: round ? "50%" : 8, flexShrink: 0, objectFit: "cover", background: "var(--bg-surface)" }} />
    ) : (
        <span style={{ width: size, height: size, borderRadius: round ? "50%" : 8, flexShrink: 0, background: "var(--bg-surface)", border: "1px solid var(--border)" }} />
    );
}

function Owner({ owner }) {
    if (!owner) return "—";
    return (
        <>
            {owner.name}
            {owner.team ? <span style={{ color: "var(--text-muted)" }}> (team)</span> : owner.username && owner.username !== owner.name ? <span style={{ color: "var(--text-muted)" }}> @{owner.username}</span> : null}
            <span className="mono" style={{ display: "block", color: "var(--text-dim)", fontSize: 11.5 }}>{owner.id}</span>
        </>
    );
}

function BotCard({ result }) {
    const { bot, app } = result;
    const appId = app?.id || bot.id;
    return (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                <Avatar src={bot.avatarUrl} />
                <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 16, fontWeight: 600, color: "var(--text)" }}>{bot.globalName || bot.username}</span>
                        <StatusBadge tone="success">Valid token</StatusBadge>
                        {bot.verified && <StatusBadge tone="info">Verified bot</StatusBadge>}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, fontSize: 12.5, color: "var(--text-muted)", flexWrap: "wrap" }}>
                        <span>@{bot.username}</span>
                        <span className="mono">{bot.id}</span>
                        <CopyButton text={bot.id} label="" />
                    </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Link to={inviteLink(appId)} className="btn-primary btn-sm" style={{ textDecoration: "none" }}>
                        <Icon name="plug" size={13} /> Make invite link
                    </Link>
                    <a href={`https://discord.com/developers/applications/${appId}/bot`} target="_blank" rel="noreferrer" className="btn-ghost btn-sm" style={{ textDecoration: "none" }}>
                        <Icon name="externalLink" size={13} /> Developer Portal
                    </a>
                </div>
            </div>

            {app ? (
                <>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 16 }}>
                        {app.name !== bot.username && <Fact label="Application">{app.name}</Fact>}
                        {app.id !== bot.id && (
                            <Fact label="Application ID"><span className="mono">{app.id}</span></Fact>
                        )}
                        <Fact label="Owner"><Owner owner={app.owner} /></Fact>
                        <Fact label="Who can add it">
                            {app.public === false ? "Only the owner (private bot)" : app.public ? "Anyone (public bot)" : "—"}
                        </Fact>
                        <Fact label="OAuth2 code grant">{app.requireCodeGrant ? "Required" : app.requireCodeGrant === false ? "Not required" : "—"}</Fact>
                        <Fact label="Servers">{fmtNum(app.guildCount)}</Fact>
                        <Fact label="User installs">{fmtNum(app.userInstallCount)}</Fact>
                    </div>
                    <div>
                        <p style={CAPTION}>Privileged intents</p>
                        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13 }}>
                            {INTENTS.map(([key, label]) => (
                                <StatusBadge key={key} tone={app.intents[key] ? "success" : "neutral"} title={app.intents[key] ? "Switched on in the Developer Portal" : "Off"}>
                                    {label}: {app.intents[key] ? "On" : "Off"}
                                </StatusBadge>
                            ))}
                        </div>
                    </div>
                    {app.interactionsUrl && (
                        <Fact label="Interactions endpoint URL">
                            <span className="mono">{app.interactionsUrl}</span>
                            <span style={{ display: "block", fontSize: 11.5, color: "var(--text-dim)" }}>
                                Slash commands go to this URL, not to the bot's gateway connection.
                            </span>
                        </Fact>
                    )}
                </>
            ) : (
                <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>Discord did not give the application details.</p>
            )}
        </div>
    );
}

function Servers({ result }) {
    const { guilds, guildsMore, app } = result;
    if (!guilds) {
        return <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>Discord did not list the bot's servers.</p>;
    }
    return (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
                Servers <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>({fmtNum(guildsMore && app?.guildCount ? app.guildCount : guilds.length)})</span>
            </h2>
            {guildsMore && (
                <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>Showing the first {fmtNum(guilds.length)} — Discord lists at most that many at once.</p>
            )}
            {guilds.length ? (
                <DataTable columns={["Server", "ID", { label: "Members", align: "right" }]} minWidth={520} flush>
                    {guilds.map((g) => (
                        <tr key={g.id}>
                            <td>
                                <span style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                                    <Avatar src={g.iconUrl} size={24} round={false} />
                                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{g.name}</span>
                                    {g.owner && <StatusBadge tone="warning">Owner</StatusBadge>}
                                </span>
                            </td>
                            <td className="mono nowrap muted">{g.id}</td>
                            <td className="num">{fmtNum(g.members)}</td>
                        </tr>
                    ))}
                </DataTable>
            ) : (
                <EmptyState compact icon="inbox" title="Not in any server" description="Add it with an invite link." />
            )}
        </div>
    );
}

export default function BotTokenCheck() {
    const [token, setToken] = useState("");
    const [show, setShow] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [result, setResult] = useState(null);

    const check = async () => {
        if (!token.trim() || busy) return;
        setBusy(true);
        setError("");
        setResult(null);
        try {
            const { data } = await api.post("/tools/bot-token/check", { token });
            setResult(data);
        } catch (err) {
            setError(err.response?.data?.error || "The check failed");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* No <form>: a lone password field in a submitted form makes browsers offer to save it. */}
            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <label className="label" htmlFor="bot-token" style={{ margin: 0 }}>Bot token</label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <input
                        id="bot-token"
                        className="input mono"
                        type={show ? "text" : "password"}
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && check()}
                        placeholder="Paste the token (a whole TOKEN=… line from a .env works too)"
                        autoComplete="off"
                        spellCheck={false}
                        data-1p-ignore
                        data-lpignore="true"
                        style={{ flex: "1 1 320px", minWidth: 0 }}
                    />
                    <button type="button" className="btn-ghost" onClick={() => setShow((v) => !v)} title={show ? "Hide" : "Show"}>
                        <Icon name={show ? "eyeOff" : "eye"} size={14} />
                    </button>
                    <button type="button" className="btn-primary" onClick={check} disabled={busy || !token.trim()}>
                        <Icon name="shieldCheck" size={14} /> {busy ? "Checking…" : "Check"}
                    </button>
                </div>
                <p style={{ margin: 0, fontSize: 11.5, color: "var(--text-dim)" }}>
                    The panel asks Discord with this token and forgets it: it is not saved or logged.
                </p>
            </div>

            {error && <Notice tone="danger">{error}</Notice>}

            {result && !result.valid && (
                <Notice tone="danger">
                    <b>Invalid token.</b> {result.reason}.
                    {result.idInToken && (
                        <>
                            {" "}It was made for the bot <span className="mono">{result.idInToken}</span> —{" "}
                            <Link to={inviteLink(result.idInToken)}>see which bot that is</Link>.
                        </>
                    )}
                </Notice>
            )}

            {result?.valid && (
                <>
                    <BotCard result={result} />
                    <Servers result={result} />
                </>
            )}
        </div>
    );
}
