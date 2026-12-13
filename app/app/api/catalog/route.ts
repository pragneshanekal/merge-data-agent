import { catalog } from "@/lib/catalog";
import { query } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  const cat = await catalog();
  const [quality] = await query(
    `select (select max(latest_data_date) from meta_data_quality) as data_as_of,
            count(*) as tests,
            count(*) filter (where status = 'warn') as warnings,
            count(*) filter (where status in ('fail', 'error')) as failures,
            (select max(built_at) from meta_data_quality) as built_at
     from meta_tests`,
  );
  return Response.json({
    metrics: [...cat.metrics.values()].map((m) => ({ name: m.metric_name, label: m.label, owner: m.owner, description: m.description, aggregation: m.aggregation })),
    tables: cat.tables.map((t) => ({ name: t.table_name, grain: t.grain, rows: t.row_count })),
    glossary_terms: cat.glossary.length,
    quality,
  });
}
