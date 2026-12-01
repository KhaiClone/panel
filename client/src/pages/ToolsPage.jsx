// ─────────────────────────────────────────────────────────────────────────────
//  Tools — the home of small features (pages/tools/registry.js): a card per
//  tool on /tools, the tool itself on /tools/<id>.
// ─────────────────────────────────────────────────────────────────────────────
import { Suspense } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { EmptyState, Icon, PageHeader } from "../components/ui";
import { TOOLS, toolById } from "./tools/registry";

function ToolCard({ tool }) {
    return (
        <Link to={`/tools/${tool.id}`} className="card card-hover"
            style={{ display: "flex", gap: 12, alignItems: "flex-start", textDecoration: "none", color: "inherit", padding: 16 }}>
            <span style={{
                width: 32, height: 32, borderRadius: 8, flexShrink: 0, display: "flex", alignItems: "center",
                justifyContent: "center", background: "var(--bg-surface)", border: "1px solid var(--border)", color: "var(--text-muted)",
            }}>
                <Icon name={tool.icon || "wrench"} size={16} />
            </span>
            <span style={{ minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 14, fontWeight: 500, color: "var(--text)" }}>{tool.title}</span>
                {tool.description && (
                    <span style={{ display: "block", fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{tool.description}</span>
                )}
            </span>
        </Link>
    );
}

function ToolView({ tool }) {
    const Tool = tool.component;
    return (
        <div className="page fade-in">
            <PageHeader title={tool.title} description={tool.description} />
            <Suspense fallback={<p style={{ fontSize: 13, color: "var(--text-muted)" }}>Loading…</p>}>
                <Tool />
            </Suspense>
        </div>
    );
}

export default function ToolsPage() {
    const { toolId } = useParams();

    if (toolId) {
        const tool = toolById(toolId);
        // A tool that was removed (or a mistyped link) lands on the list.
        return tool ? <ToolView tool={tool} /> : <Navigate to="/tools" replace />;
    }

    return (
        <div className="page fade-in">
            <PageHeader title="Tools" description="Small features that don't need a page of their own." />
            {TOOLS.length ? (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>
                    {TOOLS.map((tool) => <ToolCard key={tool.id} tool={tool} />)}
                </div>
            ) : (
                <EmptyState icon="wrench" title="No tools yet" description="Small features will show up here as they are added." />
            )}
        </div>
    );
}
