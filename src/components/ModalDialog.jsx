import { useEffect, useRef } from "react";
import { X } from "lucide-react";

/**
 * Native <dialog> modal wrapper following Modern Web Guidance:
 * - Uses showModal() + closedby="any" for light-dismiss & Esc handling
 * - Includes pointerdown/pointerup fallback when HTMLDialogElement.prototype.closedBy is absent
 * - Never adds redundant role="dialog" or aria-modal
 */
export default function ModalDialog({ open, onClose, title, icon, wide = false, children, footer }) {
  const ref = useRef(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      onClose?.();
    };
    dialog.addEventListener("close", handleClose);

    // Fallback light-dismiss when native closedby="any" is unsupported (e.g. Safari)
    let cleanupFallback = null;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onDown = (e) => {
        pressedOutside = outside(e);
      };
      const onUp = (e) => {
        if (pressedOutside && outside(e) && dialog.open) dialog.close();
      };
      dialog.addEventListener("pointerdown", onDown);
      dialog.addEventListener("pointerup", onUp);
      cleanupFallback = () => {
        dialog.removeEventListener("pointerdown", onDown);
        dialog.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      cleanupFallback?.();
    };
  }, [onClose]);

  const titleId = `modal-title-${String(title || "dialog").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  return (
    <dialog
      ref={ref}
      className={`cc-dialog${wide ? " wide" : ""}`}
      aria-labelledby={titleId}
      {...{ closedby: "any" }}
    >
      <div className="cc-modal-head">
        <h1 id={titleId}>
          {icon}
          <span>{title}</span>
        </h1>
        <button
          type="button"
          className="cc-toolbar-btn"
          aria-label="Close modal"
          onClick={() => ref.current?.close()}
        >
          <X size={18} />
        </button>
      </div>
      <div className="cc-modal-body cc-scroll">{children}</div>
      {footer ? <div className="cc-modal-footer">{footer}</div> : null}
    </dialog>
  );
}
