import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import "@/lib/pdfRenderer";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist/types/src/display/api";
import { ChevronLeft, ChevronRight, Download, FileStack, Loader2, RotateCw, Ruler, Upload, ZoomIn, ZoomOut } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isPlanMeasureEnabled } from "@/lib/plan-measure/featureGate";

type Drawing = {
  id: string;
  filename: string;
  file_path: string;
  file_size?: number;
  metadata?: { page_range?: [number, number]; part?: number; part_count?: number };
};

export function BlueprintViewer({ projectId, tenantId, onImport, onOpenTakeoff, reloadKey }: {
  projectId: string;
  tenantId: string | null;
  onImport: () => void;
  onOpenTakeoff: () => void;
  reloadKey: number;
}) {
  const [docs, setDocs] = useState<Drawing[]>([]);
  const [activeId, setActiveId] = useState("");
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(0); // 0 means fit to the available width
  const [width, setWidth] = useState(900);
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);
  const active = docs.find((d) => d.id === activeId) ?? docs[0];
  const pageOffset = Math.max(0, Number(active?.metadata?.page_range?.[0] ?? 1) - 1);

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    setLoading(true);
    supabase.from("documents")
      .select("id, filename, file_path, file_size, metadata")
      .eq("tenant_id", tenantId)
      .eq("document_type", "commercial_drawings")
      .contains("metadata", { commercial_project_id: projectId })
      .order("created_at", { ascending: true })
      .then(({ data, error: loadError }) => {
        if (cancelled) return;
        if (loadError) { setError(loadError.message); setLoading(false); return; }
        const drawings = ((data || []) as unknown as Drawing[]).filter((d) => /\.pdf$/i.test(d.file_path)).sort((a, b) => Number(a.metadata?.page_range?.[0] ?? 1) - Number(b.metadata?.page_range?.[0] ?? 1));
        setDocs(drawings);
        setActiveId((current) => drawings.some((d: Drawing) => d.id === current) ? current : drawings[0]?.id ?? "");
        setError("");
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [projectId, tenantId, reloadKey]);

  useEffect(() => {
    if (!active) { setPdf(null); setBytes(null); return; }
    let cancelled = false;
    let loaded: PDFDocumentProxy | null = null;
    setLoading(true);
    setError("");
    setPdf(null);
    setBytes(null);
    setThumbs({});
    setPageNumber(1);
    setRotation(0);
    setZoom(0);
    (async () => {
      try {
        const { data: blob, error: downloadError } = await supabase.storage.from("documents").download(active.file_path);
        if (downloadError || !blob) throw downloadError ?? new Error("The drawing file could not be opened");
        const nextBytes = new Uint8Array(await blob.arrayBuffer());
        loaded = await pdfjsLib.getDocument({ data: nextBytes.slice() }).promise;
        if (cancelled) { loaded.destroy(); return; }
        setBytes(nextBytes);
        setPdf(loaded);
        setLoading(false);
      } catch (e: unknown) {
        if (!cancelled) { setError(e instanceof Error ? e.message : "Could not open this blueprint"); setLoading(false); }
      }
    })();
    return () => { cancelled = true; loaded?.destroy(); };
  }, [active]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [activeId]);

  useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    setRendering(true);
    (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const pageRotation = (page.rotate + rotation) % 360;
        const base = page.getViewport({ scale: 1, rotation: pageRotation });
        const scale = zoom || Math.min(1.6, Math.max(0.2, (width - 28) / base.width));
        scaleRef.current = scale;
        const css = page.getViewport({ scale, rotation: pageRotation });
        const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
        const viewport = page.getViewport({ scale: scale * pixelRatio, rotation: pageRotation });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(css.width)}px`;
        canvas.style.height = `${Math.floor(css.height)}px`;
        task = page.render({ canvasContext: canvas.getContext("2d")!, viewport });
        await task.promise;
      } catch (e: unknown) {
        if (!cancelled && (!(e instanceof Error) || e.name !== "RenderingCancelledException")) setError(e instanceof Error ? e.message : "Could not draw this page");
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => { cancelled = true; task?.cancel?.(); setRendering(false); };
  }, [pdf, pageNumber, rotation, zoom, width]);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    (async () => {
      for (let number = 1; number <= pdf.numPages; number++) {
        try {
          const page = await pdf.getPage(number);
          if (cancelled) return;
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: 144 / base.width });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
          if (cancelled) return;
          const image = canvas.toDataURL("image/jpeg", 0.72);
          setThumbs((current) => ({ ...current, [number]: image }));
        } catch {
          // The full-page renderer still provides navigation if a thumbnail fails.
        }
      }
    })();
    return () => { cancelled = true; };
  }, [pdf]);

  const download = () => {
    if (!bytes || !active) return;
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = active.filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const changeZoom = (direction: number) => {
    setZoom(Math.min(4, Math.max(0.2, (zoom || scaleRef.current) + direction * 0.2)));
  };

  if (loading && !docs.length) return <Card><CardContent className="p-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></CardContent></Card>;

  if (!docs.length) return (
    <Card><CardContent className="p-10 text-center space-y-3">
      <FileStack className="h-10 w-10 mx-auto text-muted-foreground" />
      <div><h3 className="font-semibold">No blueprint pages yet</h3><p className="text-sm text-muted-foreground">Import a plan set to view its sheets here and build the takeoff.</p></div>
      <Button onClick={onImport}><Upload className="h-4 w-4 mr-2" />Import plan set</Button>
    </CardContent></Card>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={active?.id ?? ""} onValueChange={setActiveId}>
          <SelectTrigger className="w-full md:w-[440px]"><SelectValue placeholder="Choose a plan set" /></SelectTrigger>
          <SelectContent>{docs.map((doc) => <SelectItem key={doc.id} value={doc.id}>{doc.filename}</SelectItem>)}</SelectContent>
        </Select>
        <Button variant="outline" onClick={onOpenTakeoff}>View takeoff</Button>
        <Button variant="outline" onClick={onImport}><Upload className="h-4 w-4 mr-2" />Import / re-run takeoff</Button>
      </div>
      {error && <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</div>}
      <div className="grid gap-3 lg:grid-cols-[164px_minmax(0,1fr)]">
        <Card className="order-2 lg:order-1">
          <CardContent className="p-2">
            <div className="flex lg:block gap-2 overflow-x-auto lg:overflow-x-visible lg:overflow-y-auto lg:max-h-[72vh]">
              {Array.from({ length: pdf?.numPages ?? 0 }, (_, index) => index + 1).map((number) => (
                <button key={number} onClick={() => setPageNumber(number)} aria-label={`Open page ${pageOffset + number}`} aria-current={pageNumber === number ? "page" : undefined}
                  className={`shrink-0 w-28 lg:w-full rounded border-2 p-1 mb-0 lg:mb-2 text-left ${pageNumber === number ? "border-primary" : "border-border"}`}>
                  <div className="h-24 lg:h-28 flex items-center justify-center bg-muted overflow-hidden">
                    {thumbs[number] ? <img src={thumbs[number]} alt={`Page ${pageOffset + number} thumbnail`} className="max-w-full max-h-full" /> : <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                  </div>
                  <span className="block text-xs font-medium mt-1">Page {pageOffset + number}</span>
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
        <Card className="order-1 lg:order-2 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-2">
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" aria-label="Previous page" disabled={pageNumber <= 1} onClick={() => setPageNumber((n) => Math.max(1, n - 1))}><ChevronLeft className="h-4 w-4" /></Button>
              <span className="text-sm whitespace-nowrap px-2">Page {pageOffset + pageNumber} <span className="text-muted-foreground">({pageNumber} of {pdf?.numPages ?? "…"} in this file)</span></span>
              <Button variant="outline" size="icon" aria-label="Next page" disabled={!pdf || pageNumber >= pdf.numPages} onClick={() => setPageNumber((n) => Math.min(pdf?.numPages ?? n, n + 1))}><ChevronRight className="h-4 w-4" /></Button>
            </div>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" aria-label="Zoom out" onClick={() => changeZoom(-1)}><ZoomOut className="h-4 w-4" /></Button>
              <Button variant="outline" size="sm" onClick={() => setZoom(0)}>Fit</Button>
              <Button variant="outline" size="icon" aria-label="Zoom in" onClick={() => changeZoom(1)}><ZoomIn className="h-4 w-4" /></Button>
              <Button variant="outline" size="icon" aria-label="Rotate page" onClick={() => setRotation((r) => (r + 90) % 360)}><RotateCw className="h-4 w-4" /></Button>
              <Button variant="outline" size="icon" aria-label="Download blueprint" onClick={download} disabled={!bytes}><Download className="h-4 w-4" /></Button>
              {isPlanMeasureEnabled() && active && <Button variant="outline" size="sm" asChild><Link to={`/commercial/${projectId}/plans/${active.id}/measure`}><Ruler className="h-4 w-4 mr-1" />Measure</Link></Button>}
            </div>
          </div>
          <div ref={viewportRef} className="relative overflow-auto bg-muted/40 p-3 min-h-[420px] max-h-[75vh]">
            {(loading || rendering) && <div className="absolute right-4 top-4 z-10 rounded bg-background px-2 py-1 text-xs text-muted-foreground shadow-sm"><Loader2 className="h-3 w-3 animate-spin inline mr-1" />Drawing page…</div>}
            <canvas ref={canvasRef} className="block mx-auto bg-background shadow-md" aria-label={`Blueprint page ${pageOffset + pageNumber}`} />
            {!pdf && !loading && !error && <p className="text-center text-muted-foreground">Choose a blueprint file.</p>}
          </div>
        </Card>
      </div>
    </div>
  );
}
