import { useState, type ReactNode } from "react";
import { api, navigate, useAction } from "./api.ts";
import { Modal, Notice } from "./ui.tsx";

export function ConfirmAction({
  title,
  children,
  confirmLabel,
  onConfirm,
  onClose,
  onRefresh,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const action = useAction();
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!action.busy) onClose();
      }}
    >
      {children}
      <Notice>{action.error}</Notice>
      {action.errorStatus === 409 && (
        <button
          className="text-button"
          onClick={() => {
            onClose();
            onRefresh();
          }}
        >
          Refresh and close
        </button>
      )}
      <div className="modal-actions">
        <button disabled={action.busy} onClick={onClose}>
          Cancel
        </button>
        <button
          className="danger"
          disabled={action.busy}
          onClick={() => void action.run(onConfirm)}
        >
          {action.busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function DeleteSharingRecord({
  kind,
  id,
  title,
  revision,
  disabled = false,
  onRefresh,
}: {
  kind: "presentation" | "topic";
  id: string;
  title: string;
  revision: number;
  disabled?: boolean;
  onRefresh: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <button
        className="text-button danger"
        disabled={disabled}
        onClick={() => setConfirming(true)}
      >
        Delete {kind}
      </button>
      {confirming && (
        <ConfirmAction
          title={`Delete ${kind}?`}
          confirmLabel="Move to trash"
          onClose={() => setConfirming(false)}
          onRefresh={onRefresh}
          onConfirm={async () => {
            await api(
              `/${kind === "topic" ? "research-threads" : "presentations"}/${id}`,
              "DELETE",
              { revision },
            );
            navigate(
              kind === "topic" ? "sharing-trash?kind=topics" : "sharing-trash",
            );
          }}
        >
          <p>
            Move <strong>{title}</strong> to Trash?
          </p>
          <p className="muted">
            {kind === "topic"
              ? "Linked presentations will remain available. The topic and its progress history can be restored from Trash."
              : "This presentation and its slides will be hidden from the archive. You can restore them from Trash."}
          </p>
        </ConfirmAction>
      )}
    </>
  );
}

export function DeletedRecord({
  kind,
  id,
  title,
  revision,
  onRestored,
}: {
  kind: "presentation" | "topic";
  id: string;
  title: string;
  revision: number;
  onRestored: () => void;
}) {
  const action = useAction();
  return (
    <div className="panel">
      <h1>{title}</h1>
      <p>This {kind} is in Trash. Restore it to view and edit its contents.</p>
      <Notice>{action.error}</Notice>
      <div className="sharing-inline-actions">
        <button
          className="primary"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              await api(
                `/${kind === "topic" ? "research-threads" : "presentations"}/${id}/restore`,
                "POST",
                { revision },
              );
              onRestored();
            })
          }
        >
          {action.busy ? "Restoring…" : `Restore ${kind}`}
        </button>
        <a href="#sharing-trash">View Trash →</a>
      </div>
      {action.errorStatus === 409 && (
        <button className="text-button" onClick={onRestored}>
          Refresh
        </button>
      )}
    </div>
  );
}
