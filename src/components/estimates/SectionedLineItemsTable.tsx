// Sectioned line items table with Materials and Labor sections
import React, { useState, useMemo } from 'react';
import { safeText } from '@/lib/safeText';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Package,
  Hammer,
  Wrench,
  Pencil,
  Check,
  X,
  RotateCcw,
  Trash2,
  Plus,
  StickyNote,
  GripVertical,
  AlertTriangle,
  PiggyBank,
  Bold,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { LineItem } from '@/hooks/useEstimatePricing';
import { buildReorderedItemIds } from '@/lib/estimates/reorderLineItems';
import { MaterialAutocomplete } from './MaterialAutocomplete';

interface SectionedLineItemsTableProps {
  materialItems: LineItem[];
  laborItems: LineItem[];
  turnkeyItems?: LineItem[];
  changeOrderItems?: LineItem[];
  materialsTotal: number;
  laborTotal: number;
  onUpdateItem: (id: string, updates: Partial<LineItem>) => void;
  onDeleteItem?: (id: string) => void;
  onResetItem?: (id: string) => void;
  onAddItem?: (type: 'material' | 'labor' | 'turnkey' | 'change_order') => void;
  onAddTradeItem?: (tradeType: string, type: 'material' | 'labor' | 'turnkey') => void;
  onReorderItems?: (reorderedIds: string[]) => void;
  /** Active trade types declared by the parent — ensures multi-trade layout even for trades with zero items */
  activeTrades?: Array<{ type: string; label: string }>;
  editable?: boolean;
  // Sales tax from company settings (read-only)
  salesTaxEnabled?: boolean;
  salesTaxRate?: number;
  salesTaxAmount?: number;
  // Pre-calculated selling price and total with tax from pricing breakdown
  sellingPrice?: number;
  totalWithTax?: number;
  className?: string;
  // Inline add item form props
  isAddingItem?: boolean;
  addingItemType?: 'material' | 'labor' | 'turnkey' | 'change_order';
  addingTradeType?: string;
  newItem?: { item_name: string; qty: number; unit: string; unit_cost: number; notes?: string; material_id?: string };
  onNewItemChange?: (item: { item_name: string; qty: number; unit: string; unit_cost: number; notes?: string; material_id?: string }) => void;
  onSaveNewItem?: () => void;
  onCancelAddItem?: () => void;
}

const formatCurrency = (amount: number): string => {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  }).format(amount);
};

interface EditableCell {
  itemId: string;
  field: 'qty' | 'unit_cost';
}

export function SectionedLineItemsTable({
  materialItems,
  laborItems,
  turnkeyItems = [],
  changeOrderItems = [],
  materialsTotal,
  laborTotal,
  onUpdateItem,
  onDeleteItem,
  onResetItem,
  onAddItem,
  onAddTradeItem,
  onReorderItems,
  activeTrades,
  editable = true,
  salesTaxEnabled = false,
  salesTaxRate = 0,
  salesTaxAmount = 0,
  sellingPrice,
  totalWithTax,
  className = '',
  isAddingItem = false,
  addingItemType,
  addingTradeType,
  newItem,
  onNewItemChange,
  onSaveNewItem,
  onCancelAddItem,
}: SectionedLineItemsTableProps) {
  const isMobile = useIsMobile();
  const [editingCell, setEditingCell] = useState<EditableCell | null>(null);
  const [editValue, setEditValue] = useState('');

  // Pass-through items are billed at cost separately and should NOT
  // be rolled into Materials/Labor subtotals or the Direct Cost Total.
  const materialsPassThrough = materialItems
    .filter(i => i.exclude_from_overhead)
    .reduce((s, i) => s + (i.line_total || 0), 0);
  const laborPassThrough = laborItems
    .filter(i => i.exclude_from_overhead)
    .reduce((s, i) => s + (i.line_total || 0), 0);
  const passThroughTotal = materialsPassThrough + laborPassThrough;
  const displayMaterialsTotal = materialsTotal - materialsPassThrough;
  const displayLaborTotal = laborTotal - laborPassThrough;
  const displayDirectCostTotal = displayMaterialsTotal + displayLaborTotal;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const reorderSection = (items: LineItem[], oldIndex: number, newIndex: number) => {
    if (!onReorderItems) return;
    const allItems = [...materialItems, ...laborItems, ...turnkeyItems, ...changeOrderItems];
    const result = buildReorderedItemIds(allItems, items, oldIndex, newIndex);
    if (result) onReorderItems(result);
  };

  const handleDragEnd = (items: LineItem[]) => (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = items.findIndex(i => i.id === active.id);
    const newIndex = items.findIndex(i => i.id === over.id);
    reorderSection(items, oldIndex, newIndex);
  };

  const startEdit = (itemId: string, field: 'qty' | 'unit_cost', currentValue: number) => {
    setEditingCell({ itemId, field });
    setEditValue(currentValue.toString());
  };

  const cancelEdit = () => {
    // Blur active element before removing editing UI to prevent scroll jump
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setEditingCell(null);
    setEditValue('');
  };

  const saveEdit = () => {
    if (!editingCell) return;
    // Blur active element before removing editing UI to prevent scroll jump
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    const numValue = parseFloat(editValue);
    // Allow negative unit costs so discounts can be entered as line items.
    // Quantity must remain non-negative.
    const isValid = !isNaN(numValue) && (editingCell.field === 'unit_cost' ? true : numValue >= 0);
    if (isValid) {
      onUpdateItem(editingCell.itemId, { [editingCell.field]: numValue });
    }
    cancelEdit();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      saveEdit();
    } else if (e.key === 'Escape') {
      cancelEdit();
    }
  };

  const renderEditableCell = (
    item: LineItem, 
    field: 'qty' | 'unit_cost', 
    value: number,
    displayValue: string
  ) => {
    const isEditing = editingCell?.itemId === item.id && editingCell?.field === field;
    const isOverride = item.is_override && (
      (field === 'qty' && item.qty !== item.qty_original) ||
      (field === 'unit_cost' && item.unit_cost !== item.unit_cost_original)
    );

    if (isEditing) {
      return (
        <div className="flex items-center justify-end gap-1">


          <Input
            type="text"
            inputMode="decimal"
            value={editValue}
            onChange={(e) => setEditValue(e.target.value.replace(/[^0-9.\-]/g, ''))}
            onKeyDown={handleKeyDown}
            className="h-7 w-20 text-right font-mono"
            autoFocus
          />
          <Button size="icon" variant="ghost" className="h-6 w-6" onClick={saveEdit}>
            <Check className="h-3 w-3 text-green-600" />
          </Button>
          <Button size="icon" variant="ghost" className="h-6 w-6" onClick={cancelEdit}>
            <X className="h-3 w-3 text-red-600" />
          </Button>
        </div>
      );
    }

    return (
      <div 
        className={`flex items-center justify-end gap-1 cursor-pointer hover:bg-muted/50 rounded px-1 -mx-1 ${
          isOverride ? 'text-amber-600 font-medium' : ''
        }`}
        onClick={() => editable && startEdit(item.id, field, value)}
      >
        <span className="font-mono">{displayValue}</span>
        {editable && <Pencil className="h-3 w-3 opacity-0 group-hover:opacity-50" />}
      </div>
    );
  };

  // Component for note editing popover
  const NoteEditor = ({ item }: { item: LineItem }) => {
    const [noteValue, setNoteValue] = useState(item.notes || '');
    const [open, setOpen] = useState(false);
    
    const handleSave = () => {
      onUpdateItem(item.id, { notes: noteValue });
      setOpen(false);
    };

    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={`h-5 w-5 shrink-0 ${
              item.notes 
                ? 'text-amber-500 opacity-100' 
                : 'opacity-0 group-hover:opacity-50'
            }`}
            title={item.notes ? 'Edit note' : 'Add note'}
          >
            <StickyNote className="h-3 w-3" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-64" align="start">
          <div className="space-y-2">
            <Label className="text-xs font-medium">Color / Notes</Label>
            <Textarea
              value={noteValue}
              onChange={(e) => setNoteValue(e.target.value)}
              placeholder="e.g. Charcoal, 26 gauge"
              className="min-h-[60px] text-sm"
            />
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button size="sm" onClick={handleSave}>
                Save
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    );
  };

  // Inline description editor
  const DescriptionEditor = ({ item }: { item: LineItem }) => {
    const [descValue, setDescValue] = useState(item.description || '');
    const [editing, setEditing] = useState(false);

    if (editing) {
      return (
        <div className="flex flex-col gap-1 mt-0.5">
          <Textarea
            value={descValue}
            onChange={(e) => setDescValue(e.target.value)}
            className="text-xs min-h-[60px] py-1 px-2"
            rows={3}
            autoFocus
            onFocus={(e) => e.target.select()}
            onBlur={() => {
              onUpdateItem(item.id, { description: descValue });
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                onUpdateItem(item.id, { description: descValue });
                setEditing(false);
              } else if (e.key === 'Escape') {
                setEditing(false);
              }
            }}
          />
          <div className="flex justify-end gap-1">
            <Button size="icon" variant="ghost" className="h-5 w-5" onClick={() => { onUpdateItem(item.id, { description: descValue }); setEditing(false); }}>
              <Check className="h-3 w-3 text-green-600" />
            </Button>
            <Button size="icon" variant="ghost" className="h-5 w-5" onClick={() => setEditing(false)}>
              <X className="h-3 w-3 text-red-600" />
            </Button>
          </div>
        </div>
      );
    }

    const rawDesc = item.description as any;
    const desc = typeof rawDesc === 'string'
      ? rawDesc
      : (rawDesc && typeof rawDesc === 'object'
          ? String(rawDesc.description || rawDesc.name || rawDesc.code || '')
          : (rawDesc == null ? '' : String(rawDesc)));

    if (desc && desc !== item.item_name) {
      return (
        <p
          className="text-xs text-muted-foreground mt-0.5 cursor-pointer hover:text-foreground"
          onClick={() => editable && setEditing(true)}
        >
          {desc}
        </p>
      );
    }

    if (editable) {
      return (
        <p
          className="text-xs text-muted-foreground/50 mt-0.5 cursor-pointer hover:text-muted-foreground opacity-0 group-hover:opacity-100 italic"
          onClick={() => setEditing(true)}
        >
          + Add description
        </p>
      );
    }

    return null;
  };

  const renderItemActions = (item: LineItem, mobile: boolean) => (
    <div className={mobile ? "flex gap-1" : "flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity"}>
              <Button
                size="icon"
                variant="ghost"
                className={`${mobile ? "h-9 w-9" : "h-6 w-6"} ${item.emphasize ? 'text-primary opacity-100' : ''}`}
                onClick={() => onUpdateItem(item.id, { emphasize: !item.emphasize })}
                title={
                  item.emphasize
                    ? 'Highlighted: the AI scope will bold this item. Click to remove.'
                    : 'Bold this item in the AI-written scope'
                }
              >
                <Bold className="h-3 w-3" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className={`${mobile ? "h-9 w-9" : "h-6 w-6"} ${item.exclude_from_overhead ? 'text-amber-600 opacity-100' : ''}`}
                onClick={() => onUpdateItem(item.id, { exclude_from_overhead: !item.exclude_from_overhead })}
                title={
                  item.exclude_from_overhead
                    ? 'Pass-through: not applied to overhead/profit. Click to include.'
                    : 'Exclude from overhead & profit (pass-through at cost)'
                }
              >
                <PiggyBank className="h-3 w-3" />
              </Button>
              {item.is_override && onResetItem && (
                <Button
                  size="icon"
                  variant="ghost"
                  className={`${mobile ? "h-9 w-9" : "h-6 w-6"}`}
                  onClick={() => onResetItem(item.id)}
                  title="Reset to original"
                >
                  <RotateCcw className="h-3 w-3" />
                </Button>
              )}
              {onDeleteItem && (
                <Button
                  size="icon"
                  variant="ghost"
                  className={`${mobile ? "h-9 w-9" : "h-6 w-6"} text-destructive`}
                  onClick={() => {
                    if (document.activeElement instanceof HTMLElement) {
                      document.activeElement.blur();
                    }
                    onDeleteItem(item.id);
                  }}
                  title="Remove item"
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
  );

  const SortableItemRow = ({
    item,
    sectionItems,
    index,
  }: {
    item: LineItem;
    sectionItems: LineItem[];
    index: number;
  }) => {
    const {
      attributes,
      listeners,
      setNodeRef,
      transform,
      transition,
      isDragging,
    } = useSortable({ id: item.id, disabled: !editable || !onReorderItems });

    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.5 : 1,
    };

    

    if (isMobile) {
      return (
        <TableRow ref={setNodeRef} style={style} className="hover:bg-transparent">
          <TableCell colSpan={totalCols} className="px-3 py-3">
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`break-words text-sm font-medium ${item.emphasize ? 'font-bold' : ''}`}>{safeText(item.item_name)}</span>
                    {item.is_override && <Badge variant="outline" className="text-xs">Modified</Badge>}
                    {editable && <NoteEditor item={item} />}
                  </div>
                </div>
                <div className="shrink-0 text-right font-mono text-sm font-semibold">
                  {formatCurrency(item.line_total)}
                  {item.exclude_from_overhead && (
                    <div className="text-[10px] font-normal text-amber-600">pass-through</div>
                  )}
                </div>
              </div>
              <DescriptionEditor item={item} />
              {item.notes && (
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium text-amber-600">Color/Specs:</span> {safeText(item.notes)}
                </p>
              )}
              <div className="grid grid-cols-2 gap-2 rounded-md bg-muted/40 p-2 text-sm">
                <div>
                  <div className="text-[11px] uppercase text-muted-foreground">Qty</div>
                  <div className="[&>div]:justify-start">
                    {renderEditableCell(item, 'qty', item.qty ?? 0, `${Number(Number(item.qty ?? 0).toFixed(2))} ${item.unit ?? ''}`)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] uppercase text-muted-foreground">Unit cost</div>
                  <div className="[&>div]:justify-start">
                    {renderEditableCell(item, 'unit_cost', item.unit_cost, formatCurrency(item.unit_cost))}
                  </div>
                </div>
              </div>
              {editable && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                  {onReorderItems && sectionItems.length > 1 ? (
                    <div className="flex items-center gap-1" aria-label={`Reorder ${safeText(item.item_name)}`}>
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        className="h-10 w-10"
                        disabled={index === 0}
                        onClick={() => reorderSection(sectionItems, index, index - 1)}
                        aria-label={`Move ${safeText(item.item_name)} up`}
                        title="Move item up"
                      >
                        <ChevronUp className="h-5 w-5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        className="h-10 w-10"
                        disabled={index === sectionItems.length - 1}
                        onClick={() => reorderSection(sectionItems, index, index + 1)}
                        aria-label={`Move ${safeText(item.item_name)} down`}
                        title="Move item down"
                      >
                        <ChevronDown className="h-5 w-5" />
                      </Button>
                      <span className="ml-1 text-xs text-muted-foreground">Reorder</span>
                    </div>
                  ) : <span />}
                  {renderItemActions(item, true)}
                </div>
              )}
            </div>
          </TableCell>
        </TableRow>
      );
    }

    return (
      <TableRow ref={setNodeRef} style={style} className={`group ${isDragging ? 'bg-muted' : ''}`}>
        {hasDragHandle && (
          <TableCell className="w-8 px-1">
            <button
              type="button"
              className="cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 transition-opacity"
              {...attributes}
              {...listeners}
            >
              <GripVertical className="h-4 w-4" />
            </button>
          </TableCell>
        )}
        <TableCell className="font-medium align-top">
          <div className="flex items-start gap-1">
            <div className="flex-1 min-w-0">
              <div className="flex items-start gap-1 flex-wrap">
                <span className={`break-words whitespace-normal ${item.emphasize ? 'font-bold' : ''}`}>{safeText(item.item_name)}</span>
                {item.is_override && (
                  <Badge variant="outline" className="text-xs shrink-0">Modified</Badge>
                )}
                {editable && <NoteEditor item={item} />}
              </div>
              <DescriptionEditor item={item} />
              {item.notes && (
                <p className="text-xs text-muted-foreground mt-0.5">
                  <span className="text-amber-600 font-medium">Color/Specs:</span> {safeText(item.notes)}
                </p>
              )}
            </div>
          </div>
        </TableCell>
        <TableCell className="text-right">
          {renderEditableCell(item, 'qty', item.qty ?? 0, `${Number(Number(item.qty ?? 0).toFixed(2))} ${item.unit ?? ''}`)}
        </TableCell>
        <TableCell className="text-right">
          {renderEditableCell(item, 'unit_cost', item.unit_cost, formatCurrency(item.unit_cost))}
        </TableCell>
        <TableCell className="text-right font-mono font-medium">
          {formatCurrency(item.line_total)}
          {item.exclude_from_overhead && (
            <div className="text-[10px] text-amber-600 font-normal mt-0.5">pass-through</div>
          )}
        </TableCell>
        {editable && (
          <TableCell className="w-10">
            {renderItemActions(item, false)}
          </TableCell>
        )}
      </TableRow>

    );
  };

  const renderSortableItems = (items: LineItem[]) => {
    if (!editable || !onReorderItems || items.length === 0) {
      return items.map((item, index) => (
        <SortableItemRow key={item.id} item={item} sectionItems={items} index={index} />
      ));
    }
    return (
      <SortableContext items={items.map(i => i.id)} strategy={verticalListSortingStrategy}>
        {items.map((item, index) => (
          <SortableItemRow key={item.id} item={item} sectionItems={items} index={index} />
        ))}
      </SortableContext>
    );
  };

  // Resolve which section an item id belongs to (cross-section drag support)
  const sectionOfItem = (id: string): 'material' | 'labor' | 'turnkey' | 'change_order' | null => {
    if (materialItems.some(i => i.id === id)) return 'material';
    if (laborItems.some(i => i.id === id)) return 'labor';
    if (turnkeyItems.some(i => i.id === id)) return 'turnkey';
    if (changeOrderItems.some(i => i.id === id)) return 'change_order';
    return null;
  };

  const handleGlobalDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const fromSection = sectionOfItem(String(active.id));
    const toSection = sectionOfItem(String(over.id));
    if (!fromSection || !toSection) return;

    // Cross-section drop: convert item_type (e.g. change_order → material/labor)
    if (fromSection !== toSection) {
      onUpdateItem(String(active.id), { item_type: toSection });
      return;
    }

    // Same-section reorder
    const items =
      fromSection === 'material' ? materialItems
      : fromSection === 'labor' ? laborItems
      : fromSection === 'turnkey' ? turnkeyItems
      : changeOrderItems;
    handleDragEnd(items)(event);
  };


  // Calculate total columns for colSpan: base 4 + editable actions + drag handle
  const hasDragHandle = editable && !!onReorderItems && !isMobile;
  const totalCols = 4 + (editable ? 1 : 0) + (hasDragHandle ? 1 : 0);
  const subtotalLabelCols = 3 + (hasDragHandle ? 1 : 0);

  const renderSectionHeader = (
    title: string, 
    icon: React.ReactNode, 
    itemCount: number
  ) => (
    <TableRow className="bg-muted/50 hover:bg-muted/50">
      <TableCell colSpan={totalCols} className="py-2">
        <div className="flex items-center gap-2 font-semibold">
          {icon}
          {title}
          <Badge variant="secondary" className="ml-2">{itemCount}</Badge>
        </div>
      </TableCell>
    </TableRow>
  );

  const renderSectionSubtotal = (label: string, total: number) => isMobile ? (
    <TableRow className="bg-muted/30 hover:bg-muted/30 border-t">
      <TableCell colSpan={totalCols} className="px-3">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="font-medium">{label}</span>
          <span className="font-mono font-bold">{formatCurrency(total)}</span>
        </div>
      </TableCell>
    </TableRow>
  ) : (
    <TableRow className="bg-muted/30 hover:bg-muted/30 border-t">
      <TableCell colSpan={subtotalLabelCols} className="text-right font-medium">
        {label}
      </TableCell>
      <TableCell className="text-right font-mono font-bold">
        {formatCurrency(total)}
      </TableCell>
      {editable && <TableCell />}
    </TableRow>
  );

  // Auto-detect tear-off pattern
  const TEAR_OFF_PATTERN = /tear|removal|strip|dispose|haul|demo/i;

  // Split labor items into tear-off and install phases
  const { tearOffItems, installItems } = useMemo(() => {
    const tearOff = laborItems.filter(i => 
      i.labor_phase === 'tear_off' || 
      (!i.labor_phase && TEAR_OFF_PATTERN.test(i.item_name))
    );
    const install = laborItems.filter(i => !tearOff.includes(i));
    return { tearOffItems: tearOff, installItems: install };
  }, [laborItems]);


  // Group items by trade_type if multi-trade items are present
  const hasMultipleTrades = useMemo(() => {
    // If parent declares multiple active trades, use that (even if some have zero items)
    if (activeTrades && activeTrades.length > 1) return true;
    const allItems = [...materialItems, ...laborItems];
    const tradeTypes = new Set(allItems.map(i => i.trade_type).filter(Boolean));
    return tradeTypes.size > 1;
  }, [materialItems, laborItems, activeTrades]);

  // Get unique trade groups in order
  const tradeGroups = useMemo(() => {
    if (!hasMultipleTrades) return null;
    const allItems = [...materialItems, ...laborItems, ...turnkeyItems];
    const seen = new Map<string, string>(); // trade_type -> trade_label
    // Start with activeTrades from parent to ensure all trades are represented
    if (activeTrades) {
      activeTrades.forEach(t => seen.set(t.type, t.label));
    }
    allItems.forEach(item => {
      if (item.trade_type && !seen.has(item.trade_type)) {
        seen.set(item.trade_type, item.trade_label || item.trade_type);
      }
    });
    return Array.from(seen.entries()).map(([type, label]) => ({
      type,
      label,
      materials: materialItems.filter(i => i.trade_type === type),
      labor: laborItems.filter(i => i.trade_type === type),
      turnkey: turnkeyItems.filter(i => i.trade_type === type),
    }));
  }, [hasMultipleTrades, materialItems, laborItems, turnkeyItems]);

  const TRADE_ICONS: Record<string, string> = {
    roofing: '🏠',
    gutters: '🔧',
    siding: '🧱',
    interior: '🏗️',
    exterior: '🔨',
  };

  const renderTradeHeader = (tradeType: string, tradeLabel: string) => (
    <TableRow className="bg-accent/30 hover:bg-accent/30 border-t-2 border-accent">
      <TableCell colSpan={totalCols} className="py-2">
        <div className="flex items-center gap-2 font-bold text-sm">
          <span>{TRADE_ICONS[tradeType] || '📋'}</span>
          <span className="uppercase tracking-wide">{tradeLabel}</span>
        </div>
      </TableCell>
    </TableRow>
  );

  // "Add … Item" button rendered directly under the list it belongs to,
  // so each category's button sits with that category instead of in a
  // shared row at the bottom of the table.
  const renderAddItemButton = (
    itemType: 'material' | 'labor' | 'turnkey',
    tradeType?: string
  ) => {
    if (!editable) return null;
    const onClick =
      tradeType !== undefined
        ? onAddTradeItem && (() => onAddTradeItem(tradeType, itemType))
        : onAddItem && (() => onAddItem(itemType));
    if (!onClick) return null;
    const label =
      itemType === 'material'
        ? 'Add Material Item'
        : itemType === 'turnkey'
          ? 'Add Turnkey Item'
          : 'Add Labor Item';
    return (
      <TableRow className="hover:bg-muted/30">
        <TableCell colSpan={totalCols} className="py-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClick}
            className="text-muted-foreground hover:text-foreground"
          >
            <Plus className="h-4 w-4 mr-2" />
            {label}
          </Button>
        </TableCell>
      </TableRow>
    );
  };

  const renderInlineAddForm = (
    itemType: 'material' | 'labor' | 'turnkey',
    opts: {
      tradeType?: string;
      nameLabel: string;
      namePlaceholder: string;
      notesLabel: string;
      notesPlaceholder: string;
    }
  ) => {
    if (!isAddingItem || !newItem || !onNewItemChange) return null;
    if (addingItemType !== itemType) return null;
    if (opts.tradeType !== undefined && addingTradeType !== opts.tradeType) return null;
    return (
      <TableRow className="bg-primary/5 border-2 border-primary/30">
        <TableCell colSpan={totalCols} className="py-3">
          <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
            <div className="col-span-2 sm:flex-1 sm:min-w-[200px]">
              <Label className="text-xs">{opts.nameLabel}</Label>
              <MaterialAutocomplete
                value={newItem.item_name}
                onChange={(value) => onNewItemChange({ ...newItem, item_name: value })}
                onSelectMaterial={(material) => {
                  onNewItemChange({
                    ...newItem,
                    item_name: material.name,
                    unit: material.uom,
                    unit_cost: material.base_cost,
                    material_id: material.id,
                  });
                }}
                placeholder={opts.namePlaceholder}
                autoFocus
              />
            </div>
            <div className="sm:w-32">
              <Label className="text-xs">{opts.notesLabel}</Label>
              <Input
                value={newItem.notes || ''}
                onChange={(e) => onNewItemChange({ ...newItem, notes: e.target.value })}
                placeholder={opts.notesPlaceholder}
              />
            </div>
            <div className="sm:w-20">
              <Label className="text-xs">Qty</Label>
              <Input
                type="number"
                value={newItem.qty}
                onChange={(e) => onNewItemChange({ ...newItem, qty: parseFloat(e.target.value) || 0 })}
              />
            </div>
            <div className="sm:w-16">
              <Label className="text-xs">Unit</Label>
              <Input
                value={newItem.unit}
                onChange={(e) => onNewItemChange({ ...newItem, unit: e.target.value })}
                placeholder="ea"
              />
            </div>
            <div className="sm:w-24">
              <Label className="text-xs">Unit Cost</Label>
              <NumberInput
                step="0.01"
                value={newItem.unit_cost}
                onChange={(v) => onNewItemChange({ ...newItem, unit_cost: v })} allowNegative
              />
            </div>
            <Button onClick={onSaveNewItem} size="sm">
              <Check className="h-4 w-4 mr-1" />
              Add
            </Button>
            <Button variant="ghost" size="sm" onClick={onCancelAddItem}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </TableCell>
      </TableRow>
    );
  };

  return (
    <div className={className}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleGlobalDragEnd}>
      <Table className="table-fixed">
        <TableHeader className={isMobile ? 'hidden' : undefined}>
          <TableRow>
            {hasDragHandle && <TableHead className="w-8" />}
            <TableHead className="w-[40%]">Item</TableHead>

            <TableHead className="text-right w-[20%]">Qty</TableHead>
            <TableHead className="text-right w-[15%]">Unit Cost</TableHead>
            <TableHead className="text-right w-[15%]">Total</TableHead>
            {editable && <TableHead className="w-[10%]" />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {/* Multi-trade layout: group by trade, then materials/labor within each */}
          {hasMultipleTrades && tradeGroups ? (
            <>
              {tradeGroups.map(group => (
                <React.Fragment key={group.type}>
                  {renderTradeHeader(group.type, group.label)}
                  
                  {/* Materials for this trade — add button sits under the material list */}
                  {(group.materials.length > 0 || editable) && (
                    <>
                      {renderSectionHeader(
                        'MATERIALS',
                        <Package className="h-4 w-4" />,
                        group.materials.length
                      )}
                      {renderSortableItems(group.materials)}
                      {renderAddItemButton('material', group.type)}
                      {renderInlineAddForm('material', {
                        tradeType: group.type,
                        nameLabel: 'Item Name (Material)',
                        namePlaceholder: 'Search materials...',
                        notesLabel: 'Notes',
                        notesPlaceholder: 'e.g. details',
                      })}
                      {group.materials.length > 0 && renderSectionSubtotal(
                        'Materials Subtotal',
                        group.materials.filter(i => !i.exclude_from_overhead).reduce((sum, i) => sum + i.line_total, 0)
                      )}
                    </>
                  )}

                  {/* Labor for this trade — add button sits under the labor list */}
                  {(group.labor.length > 0 || editable) && (
                    <>
                      {renderSectionHeader(
                        'LABOR',
                        <Hammer className="h-4 w-4" />,
                        group.labor.length
                      )}
                      {renderSortableItems(group.labor)}
                      {renderAddItemButton('labor', group.type)}
                      {renderInlineAddForm('labor', {
                        tradeType: group.type,
                        nameLabel: 'Item Name (Labor)',
                        namePlaceholder: 'Search items...',
                        notesLabel: 'Notes',
                        notesPlaceholder: 'e.g. details',
                      })}
                      {group.labor.length > 0 && renderSectionSubtotal(
                        'Labor Subtotal',
                        group.labor.filter(i => !i.exclude_from_overhead).reduce((sum, i) => sum + i.line_total, 0)
                      )}
                    </>
                  )}

                  {/* Turnkey for this trade — add button sits under the turnkey list */}
                  {(group.turnkey.length > 0 || editable) && (
                    <>
                      {renderSectionHeader(
                        'TURNKEY',
                        <Wrench className="h-4 w-4" />,
                        group.turnkey.length
                      )}
                      {renderSortableItems(group.turnkey)}
                      {renderAddItemButton('turnkey', group.type)}
                      {renderInlineAddForm('turnkey', {
                        tradeType: group.type,
                        nameLabel: 'Item Name (Turnkey)',
                        namePlaceholder: 'Search items...',
                        notesLabel: 'Notes',
                        notesPlaceholder: 'e.g. details',
                      })}
                      {group.turnkey.length > 0 && renderSectionSubtotal(
                        'Turnkey Subtotal',
                        group.turnkey.filter(i => !i.exclude_from_overhead).reduce((sum, i) => sum + i.line_total, 0)
                      )}
                    </>
                  )}

                </React.Fragment>
              ))}
            </>
          ) : (
            <>
              {/* Single-trade layout: Materials → Tear Off → Installation */}
              
              {/* Materials Section */}
              {renderSectionHeader(
                'MATERIALS',
                <Package className="h-4 w-4" />,
                materialItems.length
              )}
              {renderSortableItems(materialItems)}
              {editable && onAddItem && (
                <TableRow className="hover:bg-muted/30">
                  <TableCell colSpan={totalCols} className="py-2">
                    <Button 
                      variant="ghost" 
                      size="sm" 
                      onClick={() => onAddItem('material')}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <Plus className="h-4 w-4 mr-2" />
                      Add Material Item
                    </Button>
                  </TableCell>
                </TableRow>
              )}
              {/* Inline Add Material Form */}
              {isAddingItem && addingItemType === 'material' && newItem && onNewItemChange && (
                <TableRow className="bg-primary/5 border-2 border-primary/30">
                  <TableCell colSpan={totalCols} className="py-3">
                    <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
                      <div className="col-span-2 sm:flex-1 sm:min-w-[200px]">
                        <Label className="text-xs">Item Name</Label>
                        <MaterialAutocomplete
                          value={newItem.item_name}
                          onChange={(value) => onNewItemChange({ ...newItem, item_name: value })}
                          onSelectMaterial={(material) => {
                            onNewItemChange({
                              ...newItem,
                              item_name: material.name,
                              unit: material.uom,
                              unit_cost: material.base_cost,
                              material_id: material.id,
                            });
                          }}
                          placeholder="Search materials..."
                          autoFocus
                        />
                      </div>
                      <div className="sm:w-32">
                        <Label className="text-xs">Color / Specs</Label>
                        <Input
                          value={newItem.notes || ''}
                          onChange={(e) => onNewItemChange({ ...newItem, notes: e.target.value })}
                          placeholder="e.g. Charcoal"
                        />
                      </div>
                      <div className="sm:w-20">
                        <Label className="text-xs">Qty</Label>
                        <Input
                          type="number"
                          value={newItem.qty}
                          onChange={(e) => onNewItemChange({ ...newItem, qty: parseFloat(e.target.value) || 0 })}
                        />
                      </div>
                      <div className="sm:w-16">
                        <Label className="text-xs">Unit</Label>
                        <Input
                          value={newItem.unit}
                          onChange={(e) => onNewItemChange({ ...newItem, unit: e.target.value })}
                          placeholder="ea"
                        />
                      </div>
                      <div className="sm:w-24">
                        <Label className="text-xs">Unit Cost</Label>
                        <NumberInput
                          step="0.01"
                          value={newItem.unit_cost}
                          onChange={(v) => onNewItemChange({ ...newItem, unit_cost: v })} allowNegative
                        />
                      </div>
                      <Button onClick={onSaveNewItem} size="sm">
                        <Check className="h-4 w-4 mr-1" />
                        Add
                      </Button>
                      <Button variant="ghost" size="sm" onClick={onCancelAddItem}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )}
              {materialItems.length > 0 && renderSectionSubtotal('Materials Subtotal', displayMaterialsTotal)}

              {/* Labor Section (Tear Off + Installation combined) */}
              {renderSectionHeader(
                'LABOR',
                <Hammer className="h-4 w-4" />,
                laborItems.length
              )}
              {renderSortableItems([...tearOffItems, ...installItems])}
              {editable && onAddItem && (
                <TableRow className="hover:bg-muted/30">
                  <TableCell colSpan={totalCols} className="py-2">
                    <div className="flex gap-2 flex-wrap">
                      <Button 
                        variant="ghost" 
                        size="sm" 
                        onClick={() => onAddItem('labor')}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <Plus className="h-4 w-4 mr-2" />
                        Add Labor Item
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onAddItem('turnkey')}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <Plus className="h-4 w-4 mr-2" />
                        Add Turnkey Item
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )}
              {/* Inline Add Labor Form */}
              {isAddingItem && (addingItemType === 'labor' || addingItemType === 'turnkey') && newItem && onNewItemChange && (
                <TableRow className="bg-primary/5 border-2 border-primary/30">
                  <TableCell colSpan={totalCols} className="py-3">
                    <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
                      <div className="flex-1 min-w-[180px]">
                        <Label className="text-xs">Item Name (Labor)</Label>
                        <MaterialAutocomplete
                          value={newItem.item_name}
                          onChange={(value) => onNewItemChange({ ...newItem, item_name: value })}
                          onSelectMaterial={(material) => {
                            onNewItemChange({
                              ...newItem,
                              item_name: material.name,
                              unit: material.uom,
                              unit_cost: material.base_cost,
                              material_id: material.id,
                            });
                          }}
                          placeholder="Search items..."
                          autoFocus
                        />
                      </div>
                      <div className="sm:w-32">
                        <Label className="text-xs">Notes</Label>
                        <Input
                          value={newItem.notes || ''}
                          onChange={(e) => onNewItemChange({ ...newItem, notes: e.target.value })}
                          placeholder="e.g. details"
                        />
                      </div>
                      <div className="sm:w-20">
                        <Label className="text-xs">Qty</Label>
                        <Input
                          type="number"
                          value={newItem.qty}
                          onChange={(e) => onNewItemChange({ ...newItem, qty: parseFloat(e.target.value) || 0 })}
                        />
                      </div>
                      <div className="sm:w-16">
                        <Label className="text-xs">Unit</Label>
                        <Input
                          value={newItem.unit}
                          onChange={(e) => onNewItemChange({ ...newItem, unit: e.target.value })}
                          placeholder="ea"
                        />
                      </div>
                      <div className="sm:w-24">
                        <Label className="text-xs">Unit Cost</Label>
                        <NumberInput
                          step="0.01"
                          value={newItem.unit_cost}
                          onChange={(v) => onNewItemChange({ ...newItem, unit_cost: v })} allowNegative
                        />
                      </div>
                      <Button onClick={onSaveNewItem} size="sm">
                        <Check className="h-4 w-4 mr-1" />
                        Add
                      </Button>
                      <Button variant="ghost" size="sm" onClick={onCancelAddItem}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )}
              {laborItems.length > 0 && renderSectionSubtotal('Labor Subtotal', displayLaborTotal)}

              {/* Turnkey Section */}
              {turnkeyItems.length > 0 && (
                <>
                  {renderSectionHeader(
                    'TURNKEY',
                    <Wrench className="h-4 w-4" />,
                    turnkeyItems.length
                  )}
                  {renderSortableItems(turnkeyItems)}
                  {renderSectionSubtotal(
                    'Turnkey Subtotal',
                    turnkeyItems.filter(i => !i.exclude_from_overhead).reduce((sum, i) => sum + i.line_total, 0)
                  )}
                </>
              )}
            </>
          )}

          {/* Empty State */}
          {materialItems.length === 0 && laborItems.length === 0 && !onAddItem && (
            <TableRow>
              <TableCell colSpan={totalCols} className="text-center py-8 text-muted-foreground">
                No line items. Select a template to populate items.
              </TableCell>
            </TableRow>
          )}

          {/* Direct Cost Total */}
          {(materialItems.length > 0 || laborItems.length > 0) && (
            <>
              <TableRow className="bg-primary/5 hover:bg-primary/5 border-t-2">
                <TableCell colSpan={subtotalLabelCols} className="text-right font-semibold text-lg">
                  Direct Cost Total
                </TableCell>
                <TableCell className="text-right font-mono font-bold text-lg">
                  {formatCurrency(displayDirectCostTotal)}
                </TableCell>
                {editable && <TableCell />}
              </TableRow>
              {passThroughTotal > 0 && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={subtotalLabelCols} className="text-right text-xs text-amber-600">
                    Pass-through (billed at cost, no overhead/profit)
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs text-amber-600">
                    {formatCurrency(passThroughTotal)}
                  </TableCell>
                  {editable && <TableCell />}
                </TableRow>
              )}
            </>
          )}

          {/* Potential Change Orders Section - NOT included in totals */}
          {renderSectionHeader(
            'POTENTIAL CHANGE ORDERS',
            <AlertTriangle className="h-4 w-4" />,
            changeOrderItems.length,
          )}
          {changeOrderItems.length > 0 ? (
            <>
              {renderSortableItems(changeOrderItems)}
              {renderSectionSubtotal(
                'Change Order Total (not included above)',
                changeOrderItems.reduce((sum, i) => sum + i.line_total, 0)
              )}
            </>
          ) : (
            <TableRow>
              <TableCell colSpan={totalCols} className="text-center py-4 text-muted-foreground text-sm italic">
                No potential change orders. Add items that may arise during the project.
              </TableCell>
            </TableRow>
          )}
          {editable && onAddItem && (
            <TableRow className="hover:bg-muted/30">
              <TableCell colSpan={totalCols} className="py-2">
                <Button 
                  variant="ghost" 
                  size="sm" 
                  onClick={() => onAddItem('change_order')}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add Change Order Item
                </Button>
              </TableCell>
            </TableRow>
          )}
          {/* Inline Add Change Order Form */}
          {isAddingItem && addingItemType === 'change_order' && newItem && onNewItemChange && (
            <TableRow className="bg-primary/5 border-2 border-primary/30">
              <TableCell colSpan={totalCols} className="py-3">
                <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
                  <div className="flex-1 min-w-[180px]">
                    <Label className="text-xs">Item Name</Label>
                    <MaterialAutocomplete
                      value={newItem.item_name}
                      onChange={(value) => onNewItemChange({ ...newItem, item_name: value })}
                      onSelectMaterial={(material) => {
                        onNewItemChange({
                          ...newItem,
                          item_name: material.name,
                          unit: material.uom,
                          unit_cost: material.base_cost,
                          material_id: material.id,
                        });
                      }}
                      placeholder="Search items..."
                      autoFocus
                    />
                  </div>
                  <div className="sm:w-32">
                    <Label className="text-xs">Notes</Label>
                    <Input
                      value={newItem.notes || ''}
                      onChange={(e) => onNewItemChange({ ...newItem, notes: e.target.value })}
                      placeholder="e.g. if needed"
                    />
                  </div>
                  <div className="sm:w-20">
                    <Label className="text-xs">Qty</Label>
                    <Input
                      type="number"
                      value={newItem.qty}
                      onChange={(e) => onNewItemChange({ ...newItem, qty: parseFloat(e.target.value) || 0 })}
                    />
                  </div>
                  <div className="sm:w-16">
                    <Label className="text-xs">Unit</Label>
                    <Input
                      value={newItem.unit}
                      onChange={(e) => onNewItemChange({ ...newItem, unit: e.target.value })}
                      placeholder="ea"
                    />
                  </div>
                  <div className="sm:w-24">
                    <Label className="text-xs">Unit Cost</Label>
                    <NumberInput
                      step="0.01"
                      value={newItem.unit_cost}
                      onChange={(v) => onNewItemChange({ ...newItem, unit_cost: v })} allowNegative
                    />
                  </div>
                  <Button onClick={onSaveNewItem} size="sm">
                    <Check className="h-4 w-4 mr-1" />
                    Add
                  </Button>
                  <Button variant="ghost" size="sm" onClick={onCancelAddItem}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      </DndContext>
    </div>
  );
}

