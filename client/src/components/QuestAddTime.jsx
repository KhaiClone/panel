import { useState } from "react";
import api from "../api/client";
import { Icon, Modal, Notice } from "./ui";

/**
 * "Add time" on an Auto Quest monthly account (owner only): add whole months to the
 * plan using the token already stored — nothing to re-paste (POST
 * /quests/:accountId/extend). It is free: no shop order is booked. The months stack on
 * top of an active plan, or revive one that expired but is still inside its renew week.
 */

const fmtDate = (iso) => {
    try {
        return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    } catch {
        return "—";
    }
};

export default function QuestAddTime({ account, onClose, onChanged }) {
    const [months, setMonths] = useState(1);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [result, setResult] = useState(null);

    const n = Math.max(1, parseInt(months, 10) || 0);

    const save = async (e) => {
        e.preventDefault();
        if (busy || n < 1) return;
        setBusy(true);
        setError(null);
        try {
            const { data } = await api.post(`/quests/${account.accountId}/extend`, { months: n });
            setResult(data);
            onChanged?.();
        } catch (err) {
            setError(err.response?.data?.error || "The time could not be added.");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal title={`Add time — ${account.username}`} onClose={onClose} width={480}>
            {result ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <Notice tone="success">
                        Added {result.months} month(s) — the plan now runs until <b>{fmtDate(result.monthlyExpiresAt)}</b>.
                    </Notice>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button type="button" className="btn-primary" onClick={onClose}>
                            Done
                        </button>
                    </div>
                </div>
            ) : (
                <form onSubmit={save} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6 }}>
                        Adds whole months to this monthly plan using the token already stored — nothing to
                        re-paste. It is free: no order is recorded. Months stack on top of the current end date
                        {account.monthlyExpiresAt && <> (<b>{fmtDate(account.monthlyExpiresAt)}</b>)</>}, or start
                        from today if the plan has already expired.
                    </p>
                    <label style={{ display: "flex", flexDirection: "column", gap: 6, maxWidth: 140 }}>
                        <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)" }}>Months</span>
                        <input
                            className="input"
                            type="number"
                            min={1}
                            autoFocus
                            value={months}
                            disabled={busy}
                            onChange={(e) => {
                                setMonths(e.target.value);
                                setError(null);
                            }}
                        />
                    </label>
                    {error && <Notice tone="danger">{error}</Notice>}
                    <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
                        <button type="button" className="btn-ghost" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="btn-primary" disabled={busy || n < 1}>
                            <Icon name="clock" /> {busy ? "Adding…" : `Add ${n} month(s)`}
                        </button>
                    </div>
                </form>
            )}
        </Modal>
    );
}
