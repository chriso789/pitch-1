import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BlueprintViewer } from "@/components/commercial/BlueprintViewer";

const { from, order, download, getDocument } = vi.hoisted(() => ({
  from: vi.fn(),
  order: vi.fn(),
  download: vi.fn(),
  getDocument: vi.fn(),
}));

vi.mock("@/lib/pdfRenderer", () => ({}));
vi.mock("@/lib/plan-measure/featureGate", () => ({ isPlanMeasureEnabled: () => false }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from, storage: { from: () => ({ download }) } },
}));
vi.mock("pdfjs-dist", () => ({ getDocument }));

const drawing = {
  id: "drawing-2",
  filename: "Plans.pdf (pages 14–15)",
  file_path: "company/project/plans-14-15.pdf",
  metadata: { page_range: [14, 15] as [number, number] },
};

function fakePdf(pageCount: number) {
  return {
    numPages: pageCount,
    destroy: vi.fn(),
    getPage: vi.fn(async () => ({
      rotate: 0,
      getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 160 * scale }),
      render: () => ({ promise: Promise.resolve() }),
    })),
  };
}

function mount() {
  return render(<MemoryRouter><BlueprintViewer projectId="project-1" tenantId="tenant-1" onImport={() => {}} onOpenTakeoff={() => {}} reloadKey={0} /></MemoryRouter>);
}

describe("Commercial blueprint viewer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      contains: vi.fn(),
      order,
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.contains.mockReturnValue(query);
    from.mockReturnValue(query);
    order.mockResolvedValue({ data: [drawing], error: null });
    download.mockResolvedValue({ data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null });
    getDocument.mockReturnValue({ promise: Promise.resolve(fakePdf(2)) });
    Object.assign(globalThis, { ResizeObserver: class {
      constructor(private callback: () => void) {}
      observe() { this.callback(); }
      disconnect() {}
    } });
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => "data:image/jpeg;base64,test");
  });

  it("keeps original plan-set page numbers and navigates page by page", async () => {
    mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "Open page 14" })).toHaveAttribute("aria-current", "page"));
    expect(screen.getByLabelText("Blueprint page 14")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Open page 15" })).toHaveAttribute("aria-current", "page"));
    expect(screen.getByLabelText("Blueprint page 15")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(from).toHaveBeenCalledWith("documents");
    expect(download).toHaveBeenCalledWith(drawing.file_path);
  });
});
