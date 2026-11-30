import { handleCronPrewarmPost } from "@/lib/services/cron-prewarm";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleCronPrewarmPost(request);
}
