import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { isTenantInvoiceDocument, resolveInvoiceTarget } from './invoice-target.ts';

const TENANT = '11111111-1111-1111-1111-111111111111';
const OTHER_TENANT = '22222222-2222-2222-2222-222222222222';
const PROJECT = '33333333-3333-3333-3333-333333333333';
const ENTRY = '44444444-4444-4444-4444-444444444444';
const CHANGE_ORDER = '55555555-5555-5555-5555-555555555555';

function service(rows: Record<string, unknown>) {
  const filters: Array<[string, string, string]> = [];
  return {
    filters,
    from(table: string) {
      const query = {
        select: (_columns: string) => query,
        eq: (column: string, value: string) => {
          filters.push([table, column, value]);
          return query;
        },
        maybeSingle: () => Promise.resolve({ data: rows[table] ?? null, error: null }),
      };
      return query;
    },
  };
}

Deno.test('Invoice project lookup is restricted to the selected company', async () => {
  const db = service({ projects: { id: PROJECT, pipeline_entry_id: ENTRY } });
  const target = await resolveInvoiceTarget(db, TENANT, PROJECT, null, null);
  assertEquals(target.projectId, PROJECT);
  assertEquals(target.pipelineEntryId, ENTRY);
  assertEquals(db.filters, [['projects', 'id', PROJECT], ['projects', 'tenant_id', TENANT]]);
});

Deno.test('A project from another company cannot receive an invoice', async () => {
  const db = service({ projects: null });
  await assertRejects(
    () => resolveInvoiceTarget(db, TENANT, PROJECT, null, null),
    Error,
    'Project not found in your company',
  );
  assertEquals(db.filters, [['projects', 'id', PROJECT], ['projects', 'tenant_id', TENANT]]);
});

Deno.test('A change order must belong to the same company and project', async () => {
  const db = service({
    projects: { id: PROJECT, pipeline_entry_id: ENTRY },
    change_orders: { id: CHANGE_ORDER, line_items: { items: [] } },
  });
  const target = await resolveInvoiceTarget(db, TENANT, PROJECT, null, CHANGE_ORDER);
  assertEquals(target.changeOrder?.id, CHANGE_ORDER);
  assertEquals(db.filters.slice(-3), [
    ['change_orders', 'id', CHANGE_ORDER],
    ['change_orders', 'project_id', PROJECT],
    ['change_orders', 'tenant_id', TENANT],
  ]);
});

Deno.test('A change order outside the project is rejected', async () => {
  const db = service({ projects: { id: PROJECT, pipeline_entry_id: ENTRY }, change_orders: null });
  await assertRejects(
    () => resolveInvoiceTarget(db, TENANT, PROJECT, null, CHANGE_ORDER),
    Error,
    'Change order not found for this project in your company',
  );
});

Deno.test('Only invoice files in the selected company storage path are accepted', () => {
  assertEquals(isTenantInvoiceDocument(`${TENANT}/${PROJECT}/material.png`, TENANT), true);
  assertEquals(isTenantInvoiceDocument(`https://example.supabase.co/storage/v1/object/public/project-invoices/${TENANT}/${PROJECT}/material.png`, TENANT), true);
  assertEquals(isTenantInvoiceDocument(`${OTHER_TENANT}/${PROJECT}/material.png`, TENANT), false);
  assertEquals(isTenantInvoiceDocument(`https://example.supabase.co/storage/v1/object/public/project-invoices/${OTHER_TENANT}/${PROJECT}/material.png`, TENANT), false);
  assertEquals(isTenantInvoiceDocument('https://example.com/invoice.png', TENANT), false);
});
