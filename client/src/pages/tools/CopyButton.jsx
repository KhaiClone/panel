import { useState } from "react";
import { Icon } from "../../components/ui";

/** A small Copy button that says "Copied" for a moment. */
export default function CopyButton({ text, label = "Copy", className = "btn-ghost btn-sm" }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            /* clipboard blocked (http, permissions) — the text is on screen to select */
        }
    };
    return (
        <button type="button" className={className} onClick={copy} disabled={!text} title={label}>
            <Icon name={copied ? "check" : "copy"} size={13} />
            {label && <span>{copied ? "Copied" : label}</span>}
        </button>
    );
}
