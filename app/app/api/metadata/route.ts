import { metaRows } from "@/lib/walkthroughs";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const table = new URL(req.url).searchParams.get("table") ?? "";
  const rows = await metaRows(table);
  if (!rows) return Response.json({ error: "Unknown metadata table." }, { status: 404 });
  return Response.json({ table, rows });
}
