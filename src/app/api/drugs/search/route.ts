import { NextResponse } from "next/server";
import { discoverAvailableRoutesFromOpenFda } from "@/lib/clinical/route-taxonomy";
import {
  createAuthenticatedSupabaseClient,
  getAuthenticatedUser,
} from "@/lib/supabase/server";
import {
  parseDrugSearchParams,
  searchDrugs,
} from "@/lib/services/drug-search";

export async function GET(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        error: "Masuk ke akun Appoteker terlebih dahulu untuk mencari obat.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { searchParams } = new URL(request.url);
  const parsed = parseDrugSearchParams(searchParams);

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Parameter pencarian tidak valid.",
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  const expandRoutesParam = searchParams.get("expandRoutes");
  const shouldExpandRoutes =
    parsed.data.mode === "generic" &&
    expandRoutesParam !== "false" &&
    expandRoutesParam !== "0";

  try {
    const supabase = await createAuthenticatedSupabaseClient(request);
    const result = await searchDrugs(parsed.data, supabase, {
      ...(shouldExpandRoutes
        ? {
            discoverRoutes: (term) =>
              discoverAvailableRoutesFromOpenFda(term, { timeoutMs: 3_500 }),
          }
        : {}),
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : "Terjadi kesalahan saat mencari obat.";
    console.error("[GET /api/drugs/search] Error:", message);
    return NextResponse.json(
      {
        error: "Gagal melakukan pencarian katalog obat.",
      },
      { status: 500 },
    );
  }
}
