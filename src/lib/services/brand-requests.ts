import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  generateDeterministicSourceKey,
  normalizeWhitespace,
  slugify,
} from "@/lib/drugs/normalize";

function optionalNullableTrimmedString(maxLength: number) {
  return z
    .string()
    .nullable()
    .optional()
    .transform((val) => {
      if (typeof val !== "string") return null;
      const cleaned = normalizeWhitespace(val);
      return cleaned.length > 0 ? cleaned : null;
    })
    .pipe(z.string().max(maxLength).nullable());
}

export const createBrandRequestSchema = z.object({
  brand_name: z
    .string()
    .transform((val) => normalizeWhitespace(val))
    .pipe(
      z
        .string()
        .min(2, "Nama merek minimal 2 karakter.")
        .max(150, "Nama merek maksimal 150 karakter."),
    ),
  active_ingredient_text: z
    .string()
    .transform((val) => normalizeWhitespace(val))
    .pipe(
      z
        .string()
        .min(2, "Zat aktif pada kemasan minimal 2 karakter.")
        .max(300, "Zat aktif maksimal 300 karakter."),
    ),
  manufacturer: optionalNullableTrimmedString(150),
  dosage_form: optionalNullableTrimmedString(100),
});

export type CreateBrandRequestInput = z.infer<typeof createBrandRequestSchema>;

export const listBrandRequestsQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected", "all"]).default("pending"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListBrandRequestsQuery = z.infer<typeof listBrandRequestsQuerySchema>;

export const ingredientLinkSchema = z.object({
  ingredient_id: z.string().uuid("ingredient_id harus berupa UUID valid."),
  strength_value: z.number().positive("strength_value harus bernilai positif.").nullable().optional(),
  strength_unit: z
    .string()
    .transform((val) => normalizeWhitespace(val))
    .pipe(z.string().max(40))
    .nullable()
    .optional(),
});

export const approveBrandRequestSchema = z.object({
  action: z.literal("approve"),
  ingredient_links: z
    .array(ingredientLinkSchema)
    .min(1, "Minimal 1 zat aktif harus ditautkan sebelum menyetujui merek."),
  brand_name: z
    .string()
    .transform((val) => normalizeWhitespace(val))
    .pipe(z.string().min(2).max(150))
    .optional(),
  manufacturer: optionalNullableTrimmedString(150),
  dosage_form: optionalNullableTrimmedString(100),
  packaging: optionalNullableTrimmedString(150),
  nie_bpom: optionalNullableTrimmedString(80),
  is_generic_branded: z.boolean().optional(),
  admin_notes: optionalNullableTrimmedString(500),
});

export const rejectBrandRequestSchema = z.object({
  action: z.literal("reject"),
  admin_notes: optionalNullableTrimmedString(500),
});

export const moderateBrandRequestSchema = z.discriminatedUnion("action", [
  approveBrandRequestSchema,
  rejectBrandRequestSchema,
]);

export type ApproveBrandRequestInput = z.input<typeof approveBrandRequestSchema>;
export type ModerateBrandRequestInput = z.infer<typeof moderateBrandRequestSchema>;

export interface DrugBrandRequestRecord {
  id: string;
  brand_name: string;
  active_ingredient_text: string;
  manufacturer: string | null;
  dosage_form: string | null;
  submitted_by: string | null;
  status: "pending" | "approved" | "rejected";
  admin_notes: string | null;
  created_at: string;
  updated_at?: string;
}

export type ApproveBrandRequestResult =
  | {
      ok: true;
      request_id: string;
      product_id: string;
      slug: string;
      source_type: "admin_verified";
      linked_ingredients_count: number;
    }
  | {
      ok: false;
      status: 400 | 404 | 409;
      error: string;
    };

export type RejectBrandRequestResult =
  | {
      ok: true;
      request: DrugBrandRequestRecord;
    }
  | {
      ok: false;
      status: 404 | 409;
      error: string;
    };

function isMissingRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    Boolean(error.message?.includes("Could not find the function"))
  );
}

export async function submitBrandRequest(
  input: CreateBrandRequestInput,
  submittedByUserId: string | null,
  supabaseAdmin: SupabaseClient,
): Promise<DrugBrandRequestRecord> {
  const { data, error } = await supabaseAdmin
    .from("drug_brand_requests")
    .insert({
      brand_name: input.brand_name,
      active_ingredient_text: input.active_ingredient_text,
      manufacturer: input.manufacturer,
      dosage_form: input.dosage_form,
      submitted_by: submittedByUserId,
      status: "pending",
      admin_notes: null,
    })
    .select(
      "id, brand_name, active_ingredient_text, manufacturer, dosage_form, submitted_by, status, admin_notes, created_at",
    )
    .single();

  if (error) {
    throw new Error(`Gagal menyimpan usulan merek obat: ${error.message}`);
  }

  return data as unknown as DrugBrandRequestRecord;
}

export async function listBrandRequests(
  query: ListBrandRequestsQuery,
  supabaseAdmin: SupabaseClient,
): Promise<{ items: DrugBrandRequestRecord[]; total: number }> {
  let builder = supabaseAdmin
    .from("drug_brand_requests")
    .select(
      "id, brand_name, active_ingredient_text, manufacturer, dosage_form, submitted_by, status, admin_notes, created_at, updated_at",
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range(query.offset, query.offset + query.limit - 1);

  if (query.status !== "all") {
    builder = builder.eq("status", query.status);
  }

  const { data, count, error } = await builder;
  if (error) {
    throw new Error(`Gagal memuat antrean drug_brand_requests: ${error.message}`);
  }

  return {
    items: (data ?? []) as unknown as DrugBrandRequestRecord[],
    total: count ?? 0,
  };
}

export async function getBrandRequestById(
  requestId: string,
  supabaseAdmin: SupabaseClient,
): Promise<DrugBrandRequestRecord | null> {
  const { data, error } = await supabaseAdmin
    .from("drug_brand_requests")
    .select(
      "id, brand_name, active_ingredient_text, manufacturer, dosage_form, submitted_by, status, admin_notes, created_at, updated_at",
    )
    .eq("id", requestId)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal membaca detail drug_brand_requests: ${error.message}`);
  }

  return (data as unknown as DrugBrandRequestRecord | null) ?? null;
}

export async function approveBrandRequest(
  requestId: string,
  rawInput: ApproveBrandRequestInput,
  supabaseAdmin: SupabaseClient,
): Promise<ApproveBrandRequestResult> {
  const parsed = approveBrandRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }

  const input = parsed.data;
  const existing = await getBrandRequestById(requestId, supabaseAdmin);
  if (!existing) {
    return {
      ok: false,
      status: 404,
      error: "Usulan merek obat tidak ditemukan.",
    };
  }

  if (existing.status !== "pending") {
    return {
      ok: false,
      status: 409,
      error: `Usulan merek sudah berstatus "${existing.status}" dan tidak dapat disetujui ulang.`,
    };
  }

  const finalBrandName = input.brand_name ?? existing.brand_name;
  const finalManufacturer = input.manufacturer ?? existing.manufacturer;
  const finalDosageForm = input.dosage_form ?? existing.dosage_form;
  const sourceKey = generateDeterministicSourceKey(
    "admin_verified",
    finalBrandName,
    finalManufacturer,
    finalDosageForm,
  );
  const slug = slugify(finalBrandName) || `produk-${sourceKey.slice(-8)}`;

  const normalizedLinks = input.ingredient_links.map((link) => ({
    ingredient_id: link.ingredient_id,
    strength_value: link.strength_value ?? null,
    strength_unit: link.strength_unit ?? null,
  }));

  // 1. Primary path: atomic PostgreSQL RPC transaction
  const { data: rpcData, error: rpcError } = await supabaseAdmin.rpc(
    "approve_drug_brand_request",
    {
      p_request_id: requestId,
      p_brand_name: finalBrandName,
      p_slug: slug,
      p_source_key: sourceKey,
      p_manufacturer: finalManufacturer,
      p_dosage_form: finalDosageForm,
      p_packaging: input.packaging,
      p_nie_bpom: input.nie_bpom,
      p_is_generic_branded: input.is_generic_branded ?? false,
      p_admin_notes: input.admin_notes,
      p_ingredient_links: normalizedLinks,
    },
  );

  if (!rpcError && rpcData) {
    const payload = rpcData as {
      request_id: string;
      product_id: string;
      slug: string;
      source_type: "admin_verified";
      linked_ingredients_count: number;
    };
    return {
      ok: true,
      request_id: payload.request_id,
      product_id: payload.product_id,
      slug: payload.slug,
      source_type: "admin_verified",
      linked_ingredients_count: payload.linked_ingredients_count,
    };
  }

  if (rpcError && !isMissingRpcError(rpcError)) {
    if (rpcError.message.includes("REQUEST_NOT_FOUND")) {
      return { ok: false, status: 404, error: "Usulan merek obat tidak ditemukan." };
    }
    if (rpcError.message.includes("REQUEST_ALREADY_PROCESSED")) {
      return {
        ok: false,
        status: 409,
        error: "Usulan merek sudah diproses sebelumnya.",
      };
    }
    if (rpcError.message.includes("INGREDIENT_NOT_FOUND")) {
      return {
        ok: false,
        status: 400,
        error: "Salah satu ingredient_id yang ditautkan tidak ditemukan pada active_ingredients.",
      };
    }
    throw new Error(`Gagal menyetujui usulan merek obat (RPC): ${rpcError.message}`);
  }

  // 2. Fallback when migration 002 RPC hasn't been applied yet
  console.warn(
    "[brand-requests] RPC approve_drug_brand_request belum tersedia. Jalankan supabase/migrations/002_drug_search_and_moderation.sql untuk transaksi atomik penuh.",
  );

  const uniqueIds = Array.from(new Set(normalizedLinks.map((l) => l.ingredient_id)));
  const { data: foundIngredients, error: checkError } = await supabaseAdmin
    .from("active_ingredients")
    .select("id")
    .in("id", uniqueIds);

  if (checkError) {
    throw new Error(`Gagal memverifikasi active_ingredients: ${checkError.message}`);
  }
  if ((foundIngredients ?? []).length !== uniqueIds.length) {
    return {
      ok: false,
      status: 400,
      error: "Salah satu ingredient_id yang ditautkan tidak ditemukan pada active_ingredients.",
    };
  }

  let finalSlug = slug;
  const { data: slugCollision } = await supabaseAdmin
    .from("drug_products")
    .select("source_key")
    .eq("slug", finalSlug)
    .maybeSingle();

  if (slugCollision && slugCollision.source_key !== sourceKey) {
    finalSlug = `${finalSlug}-${sourceKey.slice(-6)}`;
  }

  const { data: product, error: prodError } = await supabaseAdmin
    .from("drug_products")
    .upsert(
      {
        slug: finalSlug,
        source_key: sourceKey,
        source_type: "admin_verified",
        nie_bpom: input.nie_bpom,
        brand_name: finalBrandName,
        is_generic_branded: input.is_generic_branded ?? false,
        manufacturer: finalManufacturer,
        dosage_form: finalDosageForm,
        packaging: input.packaging,
        registration_status: "Aktif",
      },
      { onConflict: "source_key" },
    )
    .select("id, slug")
    .single();

  if (prodError || !product) {
    throw new Error(`Gagal meng-upsert drug_products: ${prodError?.message ?? "unknown"}`);
  }

  const { error: linkError } = await supabaseAdmin.from("product_ingredients").upsert(
    normalizedLinks.map((link) => ({
      product_id: product.id as string,
      ingredient_id: link.ingredient_id,
      strength_value: link.strength_value,
      strength_unit: link.strength_unit,
    })),
    { onConflict: "product_id,ingredient_id" },
  );

  if (linkError) {
    throw new Error(`Gagal menautkan product_ingredients: ${linkError.message}`);
  }

  const { error: updateReqError } = await supabaseAdmin
    .from("drug_brand_requests")
    .update({
      status: "approved",
      admin_notes: input.admin_notes,
    })
    .eq("id", requestId);

  if (updateReqError) {
    throw new Error(`Gagal memperbarui status drug_brand_requests: ${updateReqError.message}`);
  }

  return {
    ok: true,
    request_id: requestId,
    product_id: product.id as string,
    slug: product.slug as string,
    source_type: "admin_verified",
    linked_ingredients_count: normalizedLinks.length,
  };
}

export async function rejectBrandRequest(
  requestId: string,
  adminNotes: string | null,
  supabaseAdmin: SupabaseClient,
): Promise<RejectBrandRequestResult> {
  const { data: existing, error: fetchError } = await supabaseAdmin
    .from("drug_brand_requests")
    .select("id, status")
    .eq("id", requestId)
    .maybeSingle();

  if (fetchError) {
    throw new Error(`Gagal membaca drug_brand_requests: ${fetchError.message}`);
  }

  if (!existing) {
    return {
      ok: false,
      status: 404,
      error: "Usulan merek obat tidak ditemukan.",
    };
  }

  if (existing.status !== "pending") {
    return {
      ok: false,
      status: 409,
      error: `Usulan merek sudah berstatus "${existing.status}" dan tidak dapat ditolak ulang.`,
    };
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("drug_brand_requests")
    .update({
      status: "rejected",
      admin_notes: adminNotes,
    })
    .eq("id", requestId)
    .select(
      "id, brand_name, active_ingredient_text, manufacturer, dosage_form, submitted_by, status, admin_notes, created_at, updated_at",
    )
    .single();

  if (updateError) {
    throw new Error(`Gagal menolak usulan merek obat: ${updateError.message}`);
  }

  return {
    ok: true,
    request: updated as unknown as DrugBrandRequestRecord,
  };
}
