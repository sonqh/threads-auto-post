import { useState } from "react";
import { excelApi, getApiErrorMessage } from "@/lib/api";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";

interface ExcelImporterProps {
  onClose: () => void;
  onImportComplete: () => Promise<void>;
}

const pageSize = 25;

// REQ-UX-003
export function ExcelImporter({ onClose, onImportComplete }: ExcelImporterProps) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof excelApi.checkDuplicates>>>();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof excelApi.importExcel>>>();

  async function review() {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const data = await excelApi.checkDuplicates(file);
      setPreview(data);
      setSelected(new Set(data.rows.filter((row) => !row.error && !row.duplicateType).map(({ row }) => row)));
    } catch (err) {
      setError(getApiErrorMessage(err, "Could not read the workbook."));
    } finally {
      setBusy(false);
    }
  }

  async function confirmImport() {
    if (!file || !selected.size) return;
    setBusy(true);
    setError("");
    try {
      const saved = await excelApi.importExcel(file, Array.from(selected));
      setResult(saved);
      await onImportComplete();
    } catch (err) {
      setError(getApiErrorMessage(err, "Could not import the selected rows."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Import Excel" description="Review the workbook and select rows to save as drafts."
      onClose={onClose} busy={busy} className="max-w-2xl">
      {!result && (
        <label className="block text-sm font-medium">
          Workbook (.xlsx)
          <input type="file" name="file" accept=".xlsx" disabled={busy}
            className="mt-1 block w-full rounded-md border p-2 text-sm"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setPreview(undefined);
              setSelected(new Set());
              setPage(0);
              setError("");
            }} />
          <span className="mt-1 block font-normal text-muted-foreground">Use the worksheet “Danh Sách Bài Post”.</span>
        </label>
      )}

      {preview && !result && (
        <div className="mt-4 space-y-2">
          <p role="status" className="font-medium">
            {selected.size} selected · {preview.rows.filter((row) => row.duplicateType).length} duplicates · {preview.rows.filter((row) => row.error).length} invalid
          </p>
          <p className="text-sm text-muted-foreground">Duplicates start unchecked. Select any duplicate you want to import.</p>
          <ul className="max-h-60 space-y-1 overflow-y-auto">
            {preview.rows.slice(page * pageSize, (page + 1) * pageSize).map((row) => (
              <li key={row.row}>
                <label className="flex min-w-0 items-start gap-2 rounded-md border p-2 text-sm">
                  <input type="checkbox" className="mt-1" disabled={Boolean(row.error) || busy}
                    checked={selected.has(row.row)} onChange={(event) => {
                      const checked = event.target.checked;
                      setSelected((previous) => {
                        const next = new Set(previous);
                        if (checked) next.add(row.row);
                        else next.delete(row.row);
                        return next;
                      });
                    }} />
                  <span className="min-w-0">
                    <span className="font-medium">Row {row.row} · {row.postType ?? "Unknown type"}</span>
                    <span className="block break-words">{row.content || "Empty content"}</span>
                    {row.error && <span className="block text-red-700">{row.error}</span>}
                    {row.duplicateType && <span className="block text-amber-800">
                      {row.duplicateType === "EXACT" ? "Exact duplicate" : "Similar content"}
                    </span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {preview.rows.length > pageSize && (
            <div className="flex items-center justify-between">
              <Button size="sm" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-sm">Page {page + 1} of {Math.ceil(preview.rows.length / pageSize)}</span>
              <Button size="sm" variant="outline" disabled={(page + 1) * pageSize >= preview.rows.length} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </div>
      )}

      {result && (
        <div className="space-y-2" role="status">
          <p>{result.imported} saved · {result.errors} failed · {(preview?.totalRows ?? selected.size) - selected.size} skipped</p>
          {result.errorDetails.length > 0 && <ul className="list-inside list-disc text-sm text-red-700">
            {result.errorDetails.map(({ row, error }) => <li key={row}>Row {row}: {error}</li>)}
          </ul>}
        </div>
      )}

      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={onClose} disabled={busy}>{result ? "Done" : "Cancel"}</Button>
        {!result && (preview
          ? <Button onClick={confirmImport} disabled={busy || !selected.size}>{busy ? "Importing…" : `Import ${selected.size} Drafts`}</Button>
          : <Button onClick={review} disabled={busy || !file}>{busy ? "Checking…" : "Review Rows"}</Button>)}
      </div>
    </Modal>
  );
}
