import { Fragment, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, fetchModels, generatePdf, runOcr } from "../api";
import type { CatalogModel, OcrResult, ReportCategories } from "../api";
import { useAuth } from "../auth";

interface SelectedImage {
  file: File;
  name: string;
  size: number;
  url: string;
}

function describeError(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.status === 401) return "Session expired. Sign in again.";
  return err instanceof Error ? err.message : fallback;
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
    <dl className="details">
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
  const [model, setModel] = useState("");
  const [minConfidence, setMinConfidence] = useState(0);
  const [image, setImage] = useState<SelectedImage | null>(null);
  const [status, setStatus] = useState<{ kind: "info" | "error" | "success"; text: string } | null>(
    null,
  );
  const [processing, setProcessing] = useState(false);
  const [result, setResult] = useState<OcrResult | null>(null);
  // Letterhead PDF generated for the current result, held as a blob URL.
  const [pdf, setPdf] = useState<{ url: string; size: number } | null>(null);
  const pdfUrlRef = useRef<string | null>(null);
  const printFrameRef = useRef<HTMLIFrameElement | null>(null);

  // One input for the camera, one for the library; both native and reliable.
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const libraryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetchModels()
      .then((list) => {
        setModels(list);
        if (list.length > 0) setModel(list[0].id);
      })
      .catch(() => setStatus({ kind: "error", text: "Could not load the model list." }));
  }, []);

  // Release the PDF blob URL and the off-screen print frame on unmount.
  useEffect(() => {
    return () => {
      printFrameRef.current?.remove();
      if (pdfUrlRef.current) URL.revokeObjectURL(pdfUrlRef.current);
    };
  }, []);

  function releasePdf() {
    const url = pdfUrlRef.current;
    pdfUrlRef.current = null;
    setPdf(null);
    if (url) URL.revokeObjectURL(url);
  }

  function acceptPdf(blob: Blob) {
    const url = URL.createObjectURL(blob);
    const previous = pdfUrlRef.current;
    pdfUrlRef.current = url;
    setPdf({ url, size: blob.size });
    if (previous) URL.revokeObjectURL(previous);
  }

  // Open the system print preview for the generated PDF. Browsers print
  // documents, not blob URLs, so the PDF is loaded into an off-screen
  // iframe and printed from there.
  function printPdf() {
    if (!pdf) return;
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
      frame.dataset.pdfUrl = pdf.url;
      frame.src = pdf.url;
      return;
    }
    if (frame.dataset.pdfUrl !== pdf.url) {
      frame.dataset.pdfUrl = pdf.url;
      frame.src = pdf.url; // onload prints the freshly loaded document
      return;
    }
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  }

  function onFileChosen(file: File | null | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setStatus({ kind: "error", text: "Please choose an image file." });
      return;
    }
    if (file.size === 0) {
      setStatus({ kind: "error", text: "That file is empty." });
      return;
    }
    const url = URL.createObjectURL(file);
    setImage((previous) => {
      if (previous) URL.revokeObjectURL(previous.url);
      return { file, name: file.name || "photo.jpg", size: file.size, url };
    });
    setResult(null);
    releasePdf();
    setStatus(null);
  }

  async function process() {
    if (!image) {
      setStatus({ kind: "error", text: "Take a photo or choose a file first." });
      return;
    }
    setProcessing(true);
    setStatus({ kind: "info", text: "Processing…" });
    setResult(null);
    releasePdf();
    try {
      const ocr = await runOcr(image.file, image.name, model, minConfidence);
      setResult(ocr);
      // Every OCR call also produces the letterhead PDF for its result.
      setStatus({ kind: "info", text: "Generating PDF…" });
      try {
        acceptPdf(await generatePdf({ text: ocr.text, categories: ocr.categories }));
        setStatus({ kind: "success", text: "Done. PDF ready to print." });
      } catch (err) {
        setStatus({
          kind: "error",
          text: `OCR done, but the PDF failed: ${describeError(err, "PDF generation failed.")}`,
        });
      }
    } catch (err) {
      setStatus({ kind: "error", text: describeError(err, "OCR failed.") });
    } finally {
      setProcessing(false);
    }
  }

  const formatSize = (bytes: number) =>
    bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;

  return (
    <main className="page">
      <header className="topbar">
        <h1>My OCR App</h1>
        <div className="topbar-actions">
          <span className="muted">{user?.username}</span>
          {user?.role === "admin" && <Link to="/admin">Users</Link>}
          <button className="btn" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <section className="card">
        <h2>Image</h2>
        <div className="upload-options">
          {/* capture="environment" opens the rear camera directly to snap a
              photo on phones; on desktop it falls back to the file picker. */}
          <button className="btn btn-primary" onClick={() => cameraInputRef.current?.click()}>
            📸 Take photo
          </button>
          <button className="btn" onClick={() => libraryInputRef.current?.click()}>
            🖼 Choose from library
          </button>
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              onFileChosen(e.target.files?.[0]);
              e.target.value = ""; // allow re-picking the same file
            }}
          />
          <input
            ref={libraryInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              onFileChosen(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>

        {image && (
          <>
            <img className="preview" src={image.url} alt="Selected" />
            <p className="muted">
              {image.name} · {formatSize(image.size)}
            </p>
          </>
        )}
      </section>

      <section className="card">
        <h2>Process</h2>
        <div className="form-row">
          <label htmlFor="model">Model</label>
          <select id="model" value={model} onChange={(e) => setModel(e.target.value)}>
            {models.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label ?? entry.id}
              </option>
            ))}
          </select>
        </div>
        <div className="form-row">
          <label htmlFor="min-confidence">Min confidence: {minConfidence.toFixed(1)}</label>
          <input
            id="min-confidence"
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={minConfidence}
            onChange={(e) => setMinConfidence(Number(e.target.value))}
          />
        </div>
        <button
          className="btn btn-primary"
          onClick={process}
          disabled={processing || !image}
        >
          {processing ? "Processing…" : "Extract text"}
        </button>
        {status && <p className={`status ${status.kind}`}>{status.text}</p>}
      </section>

      {result && (
        <section className="card">
          <h2>Result</h2>
          <pre className="result-text">{result.text || "No text found"}</pre>
          {result.categories && <CategoriesView categories={result.categories} />}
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
          {pdf && (
            <div className="pdf-actions">
              <button className="btn" onClick={printPdf}>
                🖨 Print PDF
              </button>
              <span className="muted">report.pdf · {formatSize(pdf.size)}</span>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
