import { Fragment, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, fetchModels, generatePdf, runOcr } from "../api";
import type { CatalogModel, OcrResult, ReportCategories } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";

interface SelectedImage {
  file: File;
  name: string;
  size: number;
  url: string;
}

type FlowStatus = {
  kind: "info" | "error" | "success";
  text: string;
};

type SourceKind = "camera" | "library";

function describeError(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.status === 401) return "Session expired. Sign in again.";
  return err instanceof Error ? err.message : fallback;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kilobytes = bytes / 1024;
    return `${kilobytes.toFixed(kilobytes < 10 ? 1 : 0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function imageTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/webp": "WebP",
    "image/heic": "HEIC",
    "image/heif": "HEIF",
    "image/gif": "GIF",
    "image/bmp": "BMP",
    "image/tiff": "TIFF",
  };
  if (!type) return "Image";
  return labels[type.toLowerCase()] || type.replace(/^image\//i, "").toUpperCase();
}

function editorCountLabel(text: string): string {
  const characters = text.length;
  const lines = text.length === 0 ? 0 : text.split(/\r\n|\r|\n/).length;
  const characterLabel = characters === 1 ? "character" : "characters";
  const lineLabel = lines === 1 ? "line" : "lines";
  return `${characters} ${characterLabel}, ${lines} ${lineLabel}`;
}

function scrollToElement(element: HTMLElement | null): void {
  element?.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start",
  });
}

function CategoriesView({ categories }: { categories: ReportCategories }) {
  const entries: Array<[string, string | null]> = [
    ["Patient name", categories.patient_name],
    ["Title", categories.title],
    ["Diagnosis", categories.diagnosis],
    ["Notes", categories.notes],
  ];
  const rows = entries.filter((entry): entry is [string, string] => entry[1] !== null);
  if (rows.length === 0) return null;
  return (
    <dl className="category-list">
      {rows.map(([label, value]) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

export default function OcrPage() {
  const { user, signOut } = useAuth();
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [minConfidence, setMinConfidence] = useState(0);
  const [image, setImage] = useState<SelectedImage | null>(null);
  const [status, setStatus] = useState<FlowStatus | null>(null);
  const [processing, setProcessing] = useState(false);
  const [result, setResult] = useState<OcrResult | null>(null);
  const [currentText, setCurrentText] = useState("");
  const [edited, setEdited] = useState(false);
  const [pdf, setPdf] = useState<{ url: string; size: number } | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetStatus, setSheetStatus] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draftText, setDraftText] = useState("");

  const pdfUrlRef = useRef<string | null>(null);
  const pdfRequestIdRef = useRef(0);
  const printFrameRef = useRef<HTMLIFrameElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const libraryInputRef = useRef<HTMLInputElement | null>(null);
  const sheetRef = useRef<HTMLDialogElement | null>(null);
  const editorRef = useRef<HTMLDialogElement | null>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const editBtnRef = useRef<HTMLButtonElement | null>(null);
  const previewCardRef = useRef<HTMLElement | null>(null);
  const previewTitleRef = useRef<HTMLHeadingElement | null>(null);
  const resultsCardRef = useRef<HTMLElement | null>(null);
  const resultsTitleRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    let active = true;
    fetchModels()
      .then((list) => {
        if (!active) return;
        setModels(list);
        setModelsError(null);
        if (list.length > 0) setModel((previous) => previous || list[0].id);
      })
      .catch(() => {
        if (active) setModelsError("Could not load the model list. The server default will be used.");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!image) return;
    return () => URL.revokeObjectURL(image.url);
  }, [image]);

  useEffect(() => {
    if (!image) return;
    scrollToElement(previewCardRef.current);
    previewTitleRef.current?.focus({ preventScroll: true });
  }, [image]);

  useEffect(() => {
    if (!result) return;
    scrollToElement(resultsCardRef.current);
    resultsTitleRef.current?.focus({ preventScroll: true });
  }, [result]);

  useEffect(() => {
    const dialog = sheetRef.current;
    if (!dialog) return;
    if (sheetOpen && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLButtonElement>(".sheet-option")?.focus();
    } else if (!sheetOpen && dialog.open) {
      dialog.close();
    }
  }, [sheetOpen]);

  useEffect(() => {
    if (!editorOpen) return;
    const dialog = editorRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      const textarea = editorTextareaRef.current;
      if (textarea) {
        textarea.focus();
        textarea.setSelectionRange(0, 0);
        textarea.scrollTop = 0;
      }
    }
  }, [editorOpen]);

  useEffect(() => {
    return () => {
      pdfRequestIdRef.current += 1;
      printFrameRef.current?.remove();
      printFrameRef.current = null;
      if (pdfUrlRef.current) {
        URL.revokeObjectURL(pdfUrlRef.current);
        pdfUrlRef.current = null;
      }
    };
  }, []);

  function resetPdfState() {
    pdfRequestIdRef.current += 1;
    const previous = pdfUrlRef.current;
    pdfUrlRef.current = null;
    setPdf(null);
    setPdfError(null);
    setPdfBusy(false);
    if (previous) URL.revokeObjectURL(previous);
  }

  async function generatePdfFor(
    text: string,
    categories: ReportCategories | null,
    corrected: boolean,
  ): Promise<boolean> {
    const requestId = pdfRequestIdRef.current + 1;
    pdfRequestIdRef.current = requestId;
    const previous = pdfUrlRef.current;
    pdfUrlRef.current = null;
    setPdf(null);
    setPdfError(null);
    setPdfBusy(true);
    if (previous) URL.revokeObjectURL(previous);

    try {
      const payloadCategories =
        corrected && categories ? { ...categories, diagnosis: text, notes: null } : categories;
      const blob = await generatePdf({ text, categories: payloadCategories });
      if (requestId !== pdfRequestIdRef.current) return false;
      const url = URL.createObjectURL(blob);
      pdfUrlRef.current = url;
      setPdf({ url, size: blob.size });
      setPdfBusy(false);
      return true;
    } catch (err) {
      if (requestId !== pdfRequestIdRef.current) return false;
      const message = describeError(err, "PDF generation failed.");
      setPdfError(message);
      setPdfBusy(false);
      setStatus({ kind: "error", text: `PDF failed: ${message}` });
      return false;
    }
  }

  function printPdf() {
    if (!result) return;
    if (!pdf) {
      if (pdfBusy) return;
      setStatus({ kind: "info", text: "Preparing the letterhead PDF for printing..." });
      void generatePdfFor(currentText, result.categories, edited).then((ok) => {
        if (ok) {
          setStatus({
            kind: "success",
            text: "PDF ready. Choose Print PDF to open the print dialog.",
          });
        }
      });
      return;
    }

    const pdfUrl = pdf.url;
    let frame = printFrameRef.current;
    if (!frame) {
      frame = document.createElement("iframe");
      frame.setAttribute("aria-hidden", "true");
      frame.title = "Generated PDF";
      frame.style.cssText =
        "position:fixed;left:-100000px;top:0;width:800px;height:600px;border:0;";
      frame.onload = () => {
        frame?.contentWindow?.focus();
        frame?.contentWindow?.print();
      };
      document.body.appendChild(frame);
      printFrameRef.current = frame;
      frame.dataset.pdfUrl = pdfUrl;
      frame.src = pdfUrl;
      return;
    }
    if (frame.dataset.pdfUrl !== pdfUrl) {
      frame.dataset.pdfUrl = pdfUrl;
      frame.src = pdfUrl;
      return;
    }
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  }

  function openSheet() {
    setSheetStatus(null);
    setSheetOpen(true);
  }

  function closeSheet() {
    const dialog = sheetRef.current;
    if (dialog?.open) dialog.close();
    setSheetOpen(false);
  }

  function chooseSource(source: SourceKind) {
    closeSheet();
    const input = source === "camera" ? cameraInputRef.current : libraryInputRef.current;
    input?.click();
  }

  function onFileChosen(file: File | null | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setSheetStatus("That file is not an image. Choose a JPG, PNG, or WebP image.");
      setSheetOpen(true);
      return;
    }
    if (file.size === 0) {
      setSheetStatus("That file is empty. Choose another image.");
      setSheetOpen(true);
      return;
    }

    const url = URL.createObjectURL(file);
    setImage({ file, name: file.name || "photo.jpg", size: file.size, url });
    setResult(null);
    setCurrentText("");
    setEdited(false);
    resetPdfState();
    setStatus(null);
    setSheetStatus(null);
    setDraftText("");
  }

  async function process() {
    if (!image) {
      setStatus({ kind: "error", text: "Take a photo or choose an image first." });
      return;
    }

    const selectedModel = models.find((entry) => entry.id === model);
    const modelLabel = selectedModel?.label ?? (model || "the server default model");
    setProcessing(true);
    setStatus({ kind: "info", text: `Processing image with ${modelLabel}...` });
    setResult(null);
    setCurrentText("");
    setEdited(false);
    resetPdfState();

    try {
      const ocr = await runOcr(image.file, image.name, model, minConfidence);
      setResult(ocr);
      setCurrentText(ocr.text || "");
      setEdited(false);
      setStatus({ kind: "info", text: "OCR complete. Preparing the letterhead PDF..." });
      const ok = await generatePdfFor(ocr.text || "", ocr.categories, false);
      if (ok) {
        setStatus({
          kind: "success",
          text: "Done. Review the text, edit if needed, or print the PDF.",
        });
      }
    } catch (err) {
      setStatus({ kind: "error", text: describeError(err, "OCR failed.") });
    } finally {
      setProcessing(false);
    }
  }

  function closeEditorDialog() {
    const dialog = editorRef.current;
    if (dialog?.open) dialog.close();
    setEditorOpen(false);
  }

  function focusEditButton() {
    window.requestAnimationFrame(() => editBtnRef.current?.focus());
  }

  function openEditor() {
    if (!result) return;
    setDraftText(currentText);
    setEditorOpen(true);
  }

  async function saveEditing() {
    if (!result) {
      closeEditorDialog();
      return;
    }

    const nextText = draftText;
    const wasEdited = edited;
    if (nextText === currentText) {
      closeEditorDialog();
      setStatus({ kind: "info", text: "No changes made. Your text is ready to print." });
      focusEditButton();
      return;
    }

    const nextEdited = nextText !== (result.text || "");
    setCurrentText(nextText);
    setEdited(nextEdited);
    closeEditorDialog();
    setStatus({
      kind: "info",
      text: nextEdited ? "Changes saved. Updating the letterhead PDF..." : "Restoring the original letterhead layout...",
    });

    const ok = await generatePdfFor(nextText, result.categories, nextEdited);
    if (ok) {
      if (nextEdited) {
        setStatus({
          kind: "success",
          text: "Changes saved. The corrected letterhead PDF is ready to print.",
        });
      } else if (wasEdited) {
        setStatus({
          kind: "success",
          text: "Original text restored. The letterhead PDF is ready to print.",
        });
      } else {
        setStatus({ kind: "success", text: "No changes made. The letterhead PDF is ready to print." });
      }
    }
    focusEditButton();
  }

  function cancelEditing() {
    closeEditorDialog();
    setStatus({ kind: "info", text: "Editing cancelled. Your previous text is unchanged." });
    focusEditButton();
  }

  const showPreview = Boolean(image && !result);
  const showEmpty = !image && !result;
  const currentModel =
    models.find((entry) => entry.id === model)?.label ??
    (model || (modelsError ? "Server default" : "Loading models..."));
  const fabLabel = result ? "New image" : image ? "Change image" : "Add image";
  const printButtonLabel = pdfBusy
    ? edited
      ? "Updating PDF..."
      : "Preparing PDF..."
    : !pdf && pdfError
      ? "Retry PDF"
      : "Print PDF";

  return (
    <main className="page">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="scan" />
          </span>
          <div className="brand-copy">
            <h1>My OCR App</h1>
            <p>Turn note photos into editable text</p>
          </div>
        </div>
        <div className="topbar-actions">
          {user?.role === "admin" && (
            <Link
              to="/admin"
              className="btn btn-secondary btn-compact"
              title="Manage user accounts"
            >
              <Icon name="users" />
              <span>Users</span>
            </Link>
          )}
          <span className="user-chip" title={`Signed in as ${user?.username ?? ""}`}>
            <Icon name="user" />
            <span>{user?.username}</span>
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={signOut}
            title="Sign out of this account"
          >
            <Icon name="log-out" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      {showEmpty && (
        <section className="card empty-state" aria-labelledby="empty-title">
          <div className="empty-art" aria-hidden="true">
            <Icon name="scan" />
          </div>
          <p className="eyebrow">Ready when you are</p>
          <h2 id="empty-title">Add an image to extract its text</h2>
          <p>
            Use the <strong>Add image</strong> button in the bottom-right corner to take a photo or
            choose an existing image.
          </p>
          <ol className="steps-list">
            <li>
              <span className="step-number" aria-hidden="true">
                1
              </span>
              <span>Add or capture a clear image of your note.</span>
            </li>
            <li>
              <span className="step-number" aria-hidden="true">
                2
              </span>
              <span>
                Check the small preview, then choose <strong>Process image</strong> or{" "}
                <strong>Retake</strong>.
              </span>
            </li>
            <li>
              <span className="step-number" aria-hidden="true">
                3
              </span>
              <span>Edit the text if needed, then print the letterhead PDF.</span>
            </li>
          </ol>
        </section>
      )}

      {showPreview && image && (
        <section ref={previewCardRef} className="card preview-card" aria-labelledby="preview-title">
          <div className="card-heading">
            <div>
              <p className="eyebrow">Preview</p>
              <h2 id="preview-title" ref={previewTitleRef} tabIndex={-1}>
                Image ready
              </h2>
            </div>
          </div>
          <div className="preview-layout">
            <div className="preview-thumb">
              <img src={image.url} alt={`Preview of ${image.name}`} />
            </div>
            <div className="preview-copy">
              <h3>{image.name}</h3>
              <p className="helper-text">
                {imageTypeLabel(image.file.type)}
                {formatSize(image.size) ? ` \u00b7 ${formatSize(image.size)}` : ""}
              </p>
              <p className="helper-text">
                Make sure the text is sharp and fully in frame for the best result.
              </p>
            </div>
          </div>
          <div className="action-row">
            <button
              type="button"
              className={`btn btn-primary btn-large${processing ? " is-loading" : ""}`}
              onClick={() => void process()}
              disabled={processing}
              aria-describedby="preview-action-hint"
            >
              <Icon name="play" />
              <span>{processing ? "Processing..." : "Process image"}</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-large"
              onClick={openSheet}
              disabled={processing}
              aria-describedby="preview-action-hint"
            >
              <Icon name="retake" />
              <span>Retake</span>
            </button>
          </div>
          <p id="preview-action-hint" className="helper-text action-hint">
            Process image sends this picture to {currentModel}. Retake lets you capture or choose
            another image.
          </p>
          {status && (
            <p
              className={`status ${status.kind}`}
              role={status.kind === "error" ? "alert" : "status"}
            >
              {status.text}
            </p>
          )}
        </section>
      )}

      {result && (
        <section ref={resultsCardRef} className="card results-card" aria-labelledby="result-title">
          <div className="card-heading">
            <div>
              <p className="eyebrow">Result</p>
              <h2 id="result-title" ref={resultsTitleRef} tabIndex={-1}>
                Extracted text
              </h2>
            </div>
            {edited && (
              <span className="badge badge-success">
                <Icon name="check" />
                Edited
              </span>
            )}
          </div>
          {status && (
            <p
              className={`status ${status.kind}`}
              role={status.kind === "error" ? "alert" : "status"}
            >
              {status.text}
            </p>
          )}
          <div className="output-paper">
            <pre id="extracted-text" tabIndex={0}>{currentText}</pre>
          </div>
          <div className="action-grid">
            <div className="action-item">
              <button
                ref={editBtnRef}
                type="button"
                className="btn btn-secondary"
                onClick={openEditor}
                aria-describedby="edit-hint"
              >
                <Icon name="pencil" />
                <span>{edited ? "Edit again" : "Edit text"}</span>
              </button>
              <p id="edit-hint" className="helper-text">
                Open a simple editor to correct mistakes before printing.
              </p>
            </div>
            <div className="action-item">
              <button
                type="button"
                className={`btn btn-primary${pdfBusy ? " is-loading" : ""}`}
                onClick={printPdf}
                disabled={pdfBusy}
                aria-busy={pdfBusy}
                aria-describedby="print-hint"
              >
                <Icon name="printer" />
                <span>{printButtonLabel}</span>
              </button>
              <p id="print-hint" className="helper-text">
                {pdf
                  ? `report.pdf (${formatSize(pdf.size)}) opens the system print dialog with your current text, including edits.`
                  : "Once ready, opens the system print dialog with your current text, including edits."}
              </p>
            </div>
          </div>
          {result.categories && <CategoriesView categories={result.categories} />}
          <details className="details-panel">
            <summary>
              <span className="details-summary-label">
                <Icon name="info" />
                <span>Processing details</span>
              </span>
              <Icon name="chevron-down" className="details-chevron" />
            </summary>
            <dl className="details">
              <dt>Model</dt>
              <dd>{result.model.label ?? result.model.id}</dd>
              <dt>Lines</dt>
              <dd>{result.line_count}</dd>
              <dt>Time</dt>
              <dd>{result.processing_time_ms} ms</dd>
              <dt>Image</dt>
              <dd>
                {result.image.width} × {result.image.height}
              </dd>
              {result.usage && (
                <>
                  <dt>Tokens</dt>
                  <dd>
                    {result.usage.input_tokens ?? 0} in / {result.usage.output_tokens ?? 0} out
                  </dd>
                  <dt>Cost</dt>
                  <dd>
                    {result.usage.estimated_cost_usd === null
                      ? "unavailable"
                      : `$${result.usage.estimated_cost_usd.toFixed(6)}`}
                  </dd>
                </>
              )}
            </dl>
          </details>
        </section>
      )}

      <details className="card settings-card">
        <summary>
          <span className="settings-summary-label">
            <Icon name="settings" />
            <span>OCR settings</span>
          </span>
          <span className="settings-summary-model">{currentModel}</span>
          <Icon name="chevron-down" className="details-chevron" />
        </summary>
        <div className="settings-body">
          <p className="helper-text">
            Choose the model and minimum confidence before processing. Changes apply the next time
            you process an image.
          </p>
          {modelsError && (
            <p className="status error" role="alert">
              {modelsError}
            </p>
          )}
          <div className="settings-grid">
            <div className="field-group">
              <label htmlFor="model-select">OCR model</label>
              <select
                id="model-select"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                disabled={models.length === 0}
                aria-describedby="model-hint"
              >
                {models.length === 0 ? (
                  <option value="">{modelsError ? "Server default" : "Loading models..."}</option>
                ) : (
                  models.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label ?? entry.id}
                    </option>
                  ))
                )}
              </select>
              <p id="model-hint" className="helper-text">
                Select a local or cloud OCR engine.
              </p>
            </div>
            <div className="field-group">
              <div className="label-row">
                <label htmlFor="min-confidence">Minimum confidence</label>
                <output htmlFor="min-confidence">{minConfidence.toFixed(1)}</output>
              </div>
              <input
                id="min-confidence"
                type="range"
                min={0}
                max={1}
                step={0.1}
                value={minConfidence}
                onChange={(event) => setMinConfidence(Number(event.target.value))}
                aria-describedby="confidence-hint"
              />
              <p id="confidence-hint" className="helper-text">
                Hide recognized lines below this confidence score.
              </p>
            </div>
          </div>
        </div>
      </details>

      <footer className="app-footer">
        <p>&copy; 2026 My OCR App. All rights reserved.</p>
      </footer>

      <button
        id="add-image-btn"
        className="fab"
        type="button"
        onClick={openSheet}
        disabled={processing || pdfBusy}
        aria-haspopup="dialog"
        aria-controls="image-sheet"
        aria-expanded={sheetOpen}
        aria-describedby="fab-hint"
        title="Take a photo or choose an image file"
      >
        <Icon name="plus" />
        <span>{fabLabel}</span>
      </button>
      <span id="fab-hint" className="visually-hidden">
        Opens options to take a photo or choose an image file.
      </span>

      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          onFileChosen(file);
        }}
      />
      <input
        ref={libraryInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          onFileChosen(file);
        }}
      />

      <dialog
        ref={sheetRef}
        id="image-sheet"
        className="action-sheet"
        aria-labelledby="image-sheet-title"
        onClose={() => setSheetOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeSheet();
        }}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-heading">
          <div>
            <h2 id="image-sheet-title">Add an image</h2>
            <p>Choose how to bring in the note you want to convert.</p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={closeSheet}
            aria-label="Close image options"
            title="Close image options"
          >
            <Icon name="x" />
            <span>Close</span>
          </button>
        </div>
        <div className="sheet-options">
          <button
            type="button"
            className="sheet-option"
            onClick={() => chooseSource("camera")}
          >
            <span className="sheet-option-icon" aria-hidden="true">
              <Icon name="camera" />
            </span>
            <span>
              <strong>Take photo</strong>
              <small>Open your device camera and capture a new image.</small>
            </span>
          </button>
          <button
            type="button"
            className="sheet-option"
            onClick={() => chooseSource("library")}
          >
            <span className="sheet-option-icon" aria-hidden="true">
              <Icon name="image" />
            </span>
            <span>
              <strong>Choose image</strong>
              <small>Pick an existing photo or scan from this device.</small>
            </span>
          </button>
        </div>
        {sheetStatus && (
          <p className="status error sheet-status" role="alert">
            {sheetStatus}
          </p>
        )}
      </dialog>

      <dialog
        ref={editorRef}
        id="editor-dialog"
        className="editor-dialog"
        aria-labelledby="editor-title"
        aria-describedby="editor-hint"
        onCancel={(event) => {
          event.preventDefault();
          cancelEditing();
        }}
        onClose={() => setEditorOpen(false)}
      >
        <div className="editor-shell">
          <header className="editor-header">
            <p className="eyebrow">Correction</p>
            <h2 id="editor-title">Edit extracted text</h2>
          </header>
          <p id="editor-hint" className="helper-text">
            Fix any mistakes in the text below, then choose Save changes to return to the result.
            Print PDF becomes available as soon as you return.
          </p>
          <label className="editor-label" htmlFor="editor-textarea">
            Extracted text
          </label>
          <textarea
            ref={editorTextareaRef}
            id="editor-textarea"
            className="editor-textarea"
            value={draftText}
            onChange={(event) => setDraftText(event.target.value)}
            rows={12}
            spellCheck
            autoCapitalize="sentences"
            aria-describedby="editor-meta"
          />
          <div id="editor-meta" className="editor-meta">
            <span>{editorCountLabel(draftText)}</span>
            {draftText !== currentText && <span className="unsaved-note">Unsaved changes</span>}
          </div>
          <div className="editor-actions">
            <button
              type="button"
              className="btn btn-secondary btn-large"
              onClick={cancelEditing}
              aria-describedby="editor-action-hint"
            >
              <Icon name="x" />
              <span>Cancel</span>
            </button>
            <button
              type="button"
              className="btn btn-primary btn-large"
              onClick={() => void saveEditing()}
              aria-describedby="editor-action-hint"
            >
              <Icon name="check" />
              <span>Save changes</span>
            </button>
          </div>
          <p id="editor-action-hint" className="helper-text">
            Save changes keeps your corrections and updates the letterhead PDF before returning to
            the result. Cancel discards your edits.
          </p>
        </div>
      </dialog>
    </main>
  );
}
