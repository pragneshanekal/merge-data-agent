import { overview } from "@/lib/walkthroughs";

export const runtime = "nodejs";

export async function GET() {
  return Response.json(await overview());
}
