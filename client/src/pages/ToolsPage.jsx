// ─────────────────────────────────────────────────────────────────────────────
//  Tools — the home of small features (pages/tools/registry.js): a card per
//  tool on /tools, with a search over names, descriptions and keywords, and the
//  tool itself on /tools/<id>.
// ─────────────────────────────────────────────────────────────────────────────
import { Suspense, useEffect, useRef } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import { EmptyState, Icon, PageHeader, SearchInput } from "../components/ui";
import { TOOLS, searchTools, toolById } from "./tools/registry";

// Tools keep nothing between visits (user, 2026-12-06). Earlier versions left
// these in the browser — the last currency pair, the VietQR account, recent ID
// lookups, the wheel's names and winners — so opening Tools clears them.
const OLD_KEYS = ["tools.fx.pair", "tools.vietqr.last", "tools.discordId.history", "tools.wheel"];

function ToolCard({ to, icon, title, description, parent }) {
    const location = useLocation();
    return (
        // The list as it is (search included), for the tool's back button.
        <Link to={to} state={{ toolsList: location.pathname + location.search }} className="card card-hover"
            style={{ display: "flex", gap: 12, alignItems: "flex-start", textDecoration: "none", color: "inherit", padding: 16 }}>
            <span style={{
                width: 32, height: 32, borderRadius: 8, flexShrink: 0, display: "flex", alignItems: "center",
                justifyContent: "center", background: "var(--bg-surface)", border: "1px solid var(--border)", color: "var(--text-muted)",
            }}>
                <Icon name={icon || "wrench"} size={16} />
            </span>
            <span style={{ minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 14, fontWeight: 500, color: "var(--text)" }}>{title}</span>
                {parent && <span style={{ display: "block", fontSize: 11.5, color: "var(--text-dim)", marginTop: 1 }}>in {parent}</span>}
                {description && (
                    <span style={{ display: "block", fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{description}</span>
                )}
            </span>
        </Link>
    );
}

function ToolView({ tool }) {
    const Tool = tool.component;
    const location = useLocation();
    // Taken once: a tool that rewrites its own URL (Encode / Decode's ?c=) drops
    // the navigation state, and the button must still find the list.
    const back = useRef(location.state?.toolsList || "/tools");
    return (
        <div className="page fade-in">
            <Link to={back.current} className="btn-ghost btn-sm" style={{ textDecoration: "none", width: "fit-content", marginBottom: 12 }}>
                <Icon name="arrowLeft" size={13} /> All tools
            </Link>
            <PageHeader title={tool.title} description={tool.description} />
            <Suspense fallback={<p style={{ fontSize: 13, color: "var(--text-muted)" }}>Loading…</p>}>
                <Tool />
            </Suspense>
        </div>
    );
}

export default function ToolsPage() {
    const { toolId } = useParams();
    const [params, setParams] = useSearchParams();
    // In the URL, so going back from a tool finds the search as it was.
    const query = params.get("q") || "";
    const setQuery = (q) => setParams(q ? { q } : {}, { replace: true });

    useEffect(() => {
        for (const key of OLD_KEYS) {
            try {
                localStorage.removeItem(key);
            } catch {
                /* storage blocked: nothing to clear */
            }
        }
    }, []);

    if (toolId) {
        const tool = toolById(toolId);
        // A tool that was removed (or a mistyped link) lands on the list.
        return tool ? <ToolView key={tool.id} tool={tool} /> : <Navigate to="/tools" replace />;
    }

    const results = searchTools(query);

    return (
        <div className="page fade-in">
            <PageHeader title="Tools" description="Small features that don't need a page of their own." />
            {TOOLS.length > 0 && (
                <SearchInput value={query} onChange={setQuery} placeholder="Search tools — base64, morse, tiktok, invite…" style={{ maxWidth: 420, marginBottom: 16 }} />
            )}
            {results.length ? (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>
                    {results.map(({ tool, variant }) =>
                        variant ? (
                            <ToolCard key={`${tool.id}/${variant.id}`} to={variant.to} icon={tool.icon} title={variant.title} description={variant.description} parent={tool.title} />
                        ) : (
                            <ToolCard key={tool.id} to={`/tools/${tool.id}`} icon={tool.icon} title={tool.title} description={tool.description} />
                        ),
                    )}
                </div>
            ) : query ? (
                <EmptyState icon="search" title="No tool matches" description={`Nothing is called "${query}" yet.`} />
            ) : (
                <EmptyState icon="wrench" title="No tools yet" description="Small features will show up here as they are added." />
            )}
        </div>
    );
}
