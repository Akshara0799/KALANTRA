import { useRef, useState } from "react";

const chord = /Mac/.test(navigator.platform) ? "Cmd+Option+Shift+" : "Ctrl+Alt+Shift+";
const keys = `${chord}T or F6: back to the editor · ${chord}H: close`;

/**
 * Under the panel in the desktop editor: the keys that leave it (desktop-bridge.ts,
 * hostKeyAction) and the notices of the npm packages in the bundle
 * (`tantra-licenses.md`, written by the build), which ships inside the executable.
 */
export function DesktopFooter() {
  const [text, setText] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const showLicences = async () => {
    const notices =
      text ??
      (await fetch("/tantra/tantra-licenses.md")
        .then((r) => (r.ok ? r.text() : `The licence notices could not be loaded (HTTP ${r.status}).`))
        .catch(() => "The licence notices could not be loaded."));
    setText(notices);
    dialog.current?.showModal();
  };
  return (
    <div className="tantra-keys" id="tantra-keys">
      {/* One line under any panel height: the keys shorten with an ellipsis, the link stays. */}
      <span className="tantra-keys-text" title={keys}>
        <kbd>{chord}T</kbd> or <kbd>F6</kbd>: back to the editor · <kbd>{chord}H</kbd>: close
      </span>
      <button type="button" onClick={() => void showLicences()}>
        Licences
      </button>
      <dialog
        ref={dialog}
        aria-label="Licences of the panel's open-source packages"
        className="tantra-licences"
      >
        <form method="dialog">
          <button type="submit">Close</button>
        </form>
        <pre>{text}</pre>
      </dialog>
    </div>
  );
}
