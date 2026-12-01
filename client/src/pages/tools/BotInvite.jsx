// Bot invite link: a Discord OAuth2 "add this bot" link from its application
// ID, with a permissions calculator (like discordapi.com/permissions.html).
// The link is built here in the browser; the panel only looks the ID up
// (GET /api/tools/bot-invite/app/:id) to show which bot it is.
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import api from "../../api/client";
import { Field, Icon, Notice, StatusBadge } from "../../components/ui";
import CopyButton from "./CopyButton";

const ID = /^\d{17,20}$/;
const bit = (n) => 1n << BigInt(n);

// Bit numbers from discord-api-types PermissionFlagsBits; names as Discord shows them.
const GROUPS = [
    {
        label: "General",
        perms: [
            [3, "Administrator"],
            [7, "View Audit Log"],
            [19, "View Server Insights"],
            [5, "Manage Server"],
            [28, "Manage Roles"],
            [4, "Manage Channels"],
            [1, "Kick Members"],
            [2, "Ban Members"],
            [40, "Timeout Members"],
            [0, "Create Invite"],
            [26, "Change Nickname"],
            [27, "Manage Nicknames"],
            [30, "Manage Expressions"],
            [43, "Create Expressions"],
            [29, "Manage Webhooks"],
            [10, "View Channels"],
            [33, "Manage Events"],
            [44, "Create Events"],
            [41, "View Creator Monetization Analytics"],
        ],
    },
    {
        label: "Text",
        perms: [
            [11, "Send Messages"],
            [38, "Send Messages in Threads"],
            [35, "Create Public Threads"],
            [36, "Create Private Threads"],
            [14, "Embed Links"],
            [15, "Attach Files"],
            [6, "Add Reactions"],
            [18, "Use External Emojis"],
            [37, "Use External Stickers"],
            [17, "Mention @everyone, @here and All Roles"],
            [13, "Manage Messages"],
            [51, "Pin Messages"],
            [52, "Bypass Slowmode"],
            [34, "Manage Threads"],
            [16, "Read Message History"],
            [12, "Send Text-to-Speech Messages"],
            [46, "Send Voice Messages"],
            [49, "Create Polls"],
        ],
    },
    {
        label: "Voice",
        perms: [
            [20, "Connect"],
            [21, "Speak"],
            [9, "Video"],
            [42, "Use Soundboard"],
            [45, "Use External Sounds"],
            [25, "Use Voice Activity"],
            [8, "Priority Speaker"],
            [22, "Mute Members"],
            [23, "Deafen Members"],
            [24, "Move Members"],
            [32, "Request to Speak"],
        ],
    },
    {
        label: "Apps",
        perms: [
            [31, "Use Application Commands"],
            [39, "Use Activities"],
            [50, "Use External Apps"],
        ],
    },
];

const groupBits = (g) => g.perms.reduce((acc, [n]) => acc | bit(n), 0n);
const KNOWN = GROUPS.reduce((acc, g) => acc | groupBits(g), 0n);
const ADMIN = bit(3);
const bits = (...ns) => ns.reduce((acc, n) => acc | bit(n), 0n);

const PRESETS = [
    { label: "None", value: 0n },
    // Reads and writes in the channels it can see, with slash commands.
    { label: "Basic", value: bits(10, 11, 38, 14, 15, 6, 18, 16, 31) },
    // A music bot: Basic + join and speak in voice.
    { label: "Music", value: bits(10, 11, 38, 14, 15, 6, 18, 16, 31, 20, 21, 25, 9) },
    { label: "Administrator", value: ADMIN },
];

const parsePerms = (text) => (/^\d{1,20}$/.test(text.trim()) ? BigInt(text.trim()) : null);

/** What the ID belongs to, looked up a moment after typing stops. */
function useApp(id) {
    const [state, setState] = useState({ loading: false, app: null, error: "" });
    useEffect(() => {
        if (!ID.test(id)) {
            setState({ loading: false, app: null, error: "" });
            return undefined;
        }
        let live = true;
        setState({ loading: true, app: null, error: "" });
        const t = setTimeout(() => {
            api.get(`/tools/bot-invite/app/${id}`)
                .then(({ data }) => live && setState({ loading: false, app: data, error: "" }))
                .catch((err) => live && setState({ loading: false, app: null, error: err.response?.data?.error || "Could not look this ID up" }));
        }, 400);
        return () => {
            live = false;
            clearTimeout(t);
        };
    }, [id]);
    return state;
}

function AppCard({ id, lookup }) {
    if (!ID.test(id)) return null;
    if (lookup.loading) return <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>Looking the ID up…</p>;
    // The link is still built: the lookup only says which bot it is.
    if (lookup.error) return <Notice tone="warning">{lookup.error}</Notice>;
    const app = lookup.app;
    if (!app) return null;
    const icon = app.bot?.avatarUrl || app.iconUrl;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                {icon ? (
                    <img src={icon} alt="" width={40} height={40} style={{ width: 40, height: 40, borderRadius: "50%", flexShrink: 0 }} />
                ) : (
                    <span style={{ width: 40, height: 40, borderRadius: "50%", flexShrink: 0, background: "var(--bg-surface)", border: "1px solid var(--border)" }} />
                )}
                <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>{app.name}</span>
                        {app.verified && <StatusBadge tone="info">Verified</StatusBadge>}
                        {app.public === true && <StatusBadge tone="success">Public bot</StatusBadge>}
                        {app.public === false && <StatusBadge tone="warning">Private bot</StatusBadge>}
                    </div>
                    {app.bot && app.bot.username !== app.name && (
                        <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginTop: 2 }}>Bot: @{app.bot.username}</div>
                    )}
                </div>
            </div>
            {app.public === false && (
                <Notice tone="warning">Private bot: only its owner (or team) can add it — the link fails for anyone else.</Notice>
            )}
            {!app.bot && <Notice tone="warning">This application has no bot user, so the "bot" scope will fail.</Notice>}
        </div>
    );
}

function PermissionGroup({ group, perms, setPerms }) {
    const all = groupBits(group);
    return (
        <div className="card" style={{ padding: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600, flex: 1 }}>{group.label}</h3>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setPerms((p) => p | all)}>All</button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setPerms((p) => p & ~all)}>None</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: "8px 16px" }}>
                {group.perms.map(([n, label]) => {
                    const b = bit(n);
                    return (
                        <label key={n} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                            <input type="checkbox" checked={(perms & b) !== 0n} onChange={(e) => setPerms((p) => (e.target.checked ? p | b : p & ~b))} />
                            {label}
                        </label>
                    );
                })}
            </div>
        </div>
    );
}

export default function BotInvite() {
    const [params] = useSearchParams();
    const [clientId, setClientId] = useState(() => (params.get("id") || "").trim());
    const [perms, setPermsState] = useState(() => parsePerms(params.get("permissions") || "") ?? 0n);
    const [permText, setPermText] = useState(() => String(parsePerms(params.get("permissions") || "") ?? 0n));
    const [scopeBot, setScopeBot] = useState(true);
    const [scopeCommands, setScopeCommands] = useState(false);
    const [guildId, setGuildId] = useState("");
    const [lockGuild, setLockGuild] = useState(false);
    const [redirectUri, setRedirectUri] = useState("");

    const id = clientId.trim();
    const lookup = useApp(id);
    const codeGrant = !!lookup.app?.requireCodeGrant;

    // Boxes and the number move together; a number being typed waits until it parses.
    const setPerms = (next) => {
        const v = typeof next === "function" ? next(perms) : next;
        setPermsState(v);
        setPermText(String(v));
    };
    const onPermText = (text) => {
        setPermText(text);
        const v = parsePerms(text);
        if (v !== null) setPermsState(v);
    };

    const guild = guildId.trim();
    const link = useMemo(() => {
        const scopes = [scopeBot && "bot", scopeCommands && "applications.commands"].filter(Boolean);
        if (!ID.test(id) || !scopes.length) return "";
        const q = [`client_id=${id}`];
        if (scopeBot) q.push(`permissions=${perms}`);
        if (ID.test(guild)) {
            q.push(`guild_id=${guild}`);
            if (lockGuild) q.push("disable_guild_select=true");
        }
        if (codeGrant && redirectUri.trim()) {
            q.push("response_type=code", `redirect_uri=${encodeURIComponent(redirectUri.trim())}`);
        }
        q.push(`scope=${scopes.map(encodeURIComponent).join("%20")}`);
        return `https://discord.com/oauth2/authorize?${q.join("&")}`;
    }, [id, perms, scopeBot, scopeCommands, guild, lockGuild, codeGrant, redirectUri]);

    const missing = !id
        ? "Enter the bot's application ID."
        : !ID.test(id)
          ? "An application ID is a number of 17–20 digits."
          : !scopeBot && !scopeCommands
            ? "Pick at least one scope."
            : "";
    const unknownBits = perms & ~KNOWN;

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14 }}>
                    <Field label="Application ID" hint="Developer Portal → the bot's application → General Information. For most bots it is the bot's own user ID.">
                        <input className="input mono" value={clientId} onChange={(e) => setClientId(e.target.value.replace(/\s/g, ""))}
                            placeholder="123456789012345678" inputMode="numeric" spellCheck={false} />
                    </Field>
                    <Field label="Server ID (optional)" hint="Picks this server on Discord's page.">
                        <input className="input mono" value={guildId} onChange={(e) => setGuildId(e.target.value.replace(/\s/g, ""))}
                            placeholder="Any server" inputMode="numeric" spellCheck={false} />
                    </Field>
                </div>
                <AppCard id={id} lookup={lookup} />
                <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 13 }}>
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)" }}>Scopes</span>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                        <input type="checkbox" checked={scopeBot} onChange={(e) => setScopeBot(e.target.checked)} />
                        <span className="mono">bot</span>
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                        <input type="checkbox" checked={scopeCommands} onChange={(e) => setScopeCommands(e.target.checked)} />
                        <span className="mono">applications.commands</span>
                    </label>
                    {ID.test(guild) && (
                        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                            <input type="checkbox" checked={lockGuild} onChange={(e) => setLockGuild(e.target.checked)} />
                            Don't allow another server
                        </label>
                    )}
                </div>
                {codeGrant && (
                    <Field label="Redirect URI" hint="This bot requires the OAuth2 code grant: Discord sends people back to one of the redirect URIs set in its Developer Portal.">
                        <input className="input mono" value={redirectUri} onChange={(e) => setRedirectUri(e.target.value)} placeholder="https://…" spellCheck={false} />
                    </Field>
                )}
            </div>

            {scopeBot && (
                <>
                    <div style={{ display: "flex", alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
                        <div style={{ width: 240 }}>
                            <Field label="Permissions integer" hint="Paste one to tick its boxes.">
                                <input className="input mono" value={permText} onChange={(e) => onPermText(e.target.value)} inputMode="numeric" spellCheck={false}
                                    style={parsePerms(permText) === null ? { borderColor: "var(--danger)" } : undefined} />
                            </Field>
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingBottom: 22 }}>
                            {PRESETS.map((p) => (
                                <button key={p.label} type="button" className={`chip${perms === p.value ? " active" : ""}`} onClick={() => setPerms(p.value)}>
                                    {p.label}
                                </button>
                            ))}
                        </div>
                    </div>
                    {(perms & ADMIN) !== 0n && (
                        <Notice tone="warning">Administrator gives every permission and skips channel overwrites — the other boxes no longer matter.</Notice>
                    )}
                    {unknownBits !== 0n && (
                        <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>
                            The number also has bits this page has no box for (<span className="mono">{String(unknownBits)}</span>); they stay in the link.
                        </p>
                    )}
                    {GROUPS.map((g) => <PermissionGroup key={g.label} group={g} perms={perms} setPerms={setPerms} />)}
                </>
            )}

            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10, position: "sticky", bottom: 0 }}>
                <span className="label" style={{ margin: 0 }}>Invite link</span>
                {link ? (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <input className="input mono" readOnly value={link} onFocus={(e) => e.target.select()} style={{ flex: "1 1 320px", minWidth: 0 }} />
                        <CopyButton text={link} className="btn-primary" />
                        <a href={link} target="_blank" rel="noreferrer" className="btn-ghost" style={{ textDecoration: "none" }}>
                            <Icon name="externalLink" size={14} /> Open
                        </a>
                    </div>
                ) : (
                    <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>{missing}</p>
                )}
            </div>
        </div>
    );
}
