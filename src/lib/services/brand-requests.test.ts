import { describe, expect, it, vi } from "vitest";
import {
  approveBrandRequest,
  createBrandRequestSchema,
  moderateBrandRequestSchema,
  rejectBrandRequest,
  submitBrandRequest,
} from "./brand-requests";

describe("brand request Zod schemas", () => {
  it("validates public brand request submission and trims optional fields", () => {
    const parsed = createBrandRequestSchema.safeParse({
      brand_name: "  Sanmol Forte Baru  ",
      active_ingredient_text: "Paracetamol 650 mg",
      manufacturer: "  Sanbe Farma ",
      dosage_form: "",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        brand_name: "Sanmol Forte Baru",
        active_ingredient_text: "Paracetamol 650 mg",
        manufacturer: "Sanbe Farma",
        dosage_form: null,
      });
    }
  });

  it("rejects approval payload without at least one valid ingredient_id link", () => {
    const emptyLinks = moderateBrandRequestSchema.safeParse({
      action: "approve",
      ingredient_links: [],
    });
    expect(emptyLinks.success).toBe(false);

    const invalidUuid = moderateBrandRequestSchema.safeParse({
      action: "approve",
      ingredient_links: [{ ingredient_id: "not-a-uuid" }],
    });
    expect(invalidUuid.success).toBe(false);
  });

  it("accepts valid approve and reject moderation payloads", () => {
    const approve = moderateBrandRequestSchema.safeParse({
      action: "approve",
      ingredient_links: [
        {
          ingredient_id: "11111111-1111-4111-8111-111111111111",
          strength_value: 500,
          strength_unit: "mg",
        },
      ],
      nie_bpom: "DBL2612345610A1",
      admin_notes: "Terverifikasi sesuai kemasan BPOM.",
    });
    expect(approve.success).toBe(true);

    const reject = moderateBrandRequestSchema.safeParse({
      action: "reject",
      admin_notes: "Duplikat merek yang sudah terdaftar.",
    });
    expect(reject.success).toBe(true);
  });
});

describe("submitBrandRequest", () => {
  it("forces status='pending' and admin_notes=null on insert", async () => {
    const single = vi.fn().mockResolvedValue({
      data: {
        id: "req-1",
        brand_name: "Parameksindo",
        active_ingredient_text: "Paracetamol 500 mg",
        manufacturer: "PT Contoh Farma",
        dosage_form: "Tablet",
        submitted_by: null,
        status: "pending",
        admin_notes: null,
        created_at: "2026-11-28T12:00:00.000Z",
      },
      error: null,
    });
    const select = vi.fn().mockReturnValue({ single });
    const insert = vi.fn().mockReturnValue({ select });
    const from = vi.fn().mockReturnValue({ insert });

    const created = await submitBrandRequest(
      {
        brand_name: "Parameksindo",
        active_ingredient_text: "Paracetamol 500 mg",
        manufacturer: "PT Contoh Farma",
        dosage_form: "Tablet",
      },
      null,
      { from } as unknown as Parameters<typeof submitBrandRequest>[2],
    );

    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        brand_name: "Parameksindo",
        status: "pending",
        admin_notes: null,
        submitted_by: null,
      }),
    );
    expect(created.status).toBe("pending");
  });
});

describe("approveBrandRequest", () => {
  it("approves pending request via atomic RPC with source_type='admin_verified'", async () => {
    const requestRow = {
      id: "22222222-2222-4222-8222-222222222222",
      brand_name: "ObatLokalBaru",
      active_ingredient_text: "Paracetamol 500 mg",
      manufacturer: "PT Farma Baru",
      dosage_form: "Kaplet",
      submitted_by: null,
      status: "pending",
      admin_notes: null,
      created_at: "2026-11-28T10:00:00.000Z",
    };

    const maybeSingle = vi.fn().mockResolvedValue({ data: requestRow, error: null });
    const eqSelect = vi.fn().mockReturnValue({ maybeSingle });
    const selectReq = vi.fn().mockReturnValue({ eq: eqSelect });

    const rpc = vi.fn().mockResolvedValue({
      data: {
        request_id: requestRow.id,
        product_id: "33333333-3333-4333-8333-333333333333",
        slug: "obatlokalbaru",
        source_type: "admin_verified",
        linked_ingredients_count: 1,
      },
      error: null,
    });

    const from = vi.fn().mockReturnValue({ select: selectReq });

    const result = await approveBrandRequest(
      requestRow.id,
      {
        action: "approve",
        ingredient_links: [
          {
            ingredient_id: "11111111-1111-4111-8111-111111111111",
            strength_value: 500,
            strength_unit: "mg",
          },
        ],
        admin_notes: "Disetujui Admin",
      },
      { from, rpc } as unknown as Parameters<typeof approveBrandRequest>[2],
    );

    expect(rpc).toHaveBeenCalledWith(
      "approve_drug_brand_request",
      expect.objectContaining({
        p_request_id: requestRow.id,
        p_brand_name: "ObatLokalBaru",
        p_slug: "obatlokalbaru",
        p_source_key: expect.stringMatching(/^admin_verified:obatlokalbaru:/),
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source_type).toBe("admin_verified");
      expect(result.linked_ingredients_count).toBe(1);
    }
  });

  it("returns 409 conflict when attempting to approve an already processed request", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        id: "22222222-2222-4222-8222-222222222222",
        brand_name: "SudahDiproses",
        active_ingredient_text: "Paracetamol",
        manufacturer: null,
        dosage_form: null,
        submitted_by: null,
        status: "approved",
        admin_notes: null,
        created_at: "2026-11-28T10:00:00.000Z",
      },
      error: null,
    });
    const from = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ maybeSingle }),
      }),
    });

    const result = await approveBrandRequest(
      "22222222-2222-4222-8222-222222222222",
      {
        action: "approve",
        ingredient_links: [
          { ingredient_id: "11111111-1111-4111-8111-111111111111" },
        ],
      },
      { from, rpc: vi.fn() } as unknown as Parameters<typeof approveBrandRequest>[2],
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(409);
    }
  });
});

describe("rejectBrandRequest", () => {
  it("updates a pending request status to rejected with admin notes", async () => {
    const requestId = "22222222-2222-4222-8222-222222222222";
    const maybeSingle = vi.fn().mockResolvedValue({
      data: { id: requestId, status: "pending" },
      error: null,
    });
    const singleUpdate = vi.fn().mockResolvedValue({
      data: {
        id: requestId,
        brand_name: "MerekDuplikat",
        active_ingredient_text: "Paracetamol",
        manufacturer: null,
        dosage_form: null,
        submitted_by: null,
        status: "rejected",
        admin_notes: "Sudah ada di katalog",
        created_at: "2026-11-28T10:00:00.000Z",
      },
      error: null,
    });

    const from = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ maybeSingle }),
      }),
      update: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({ single: singleUpdate }),
        }),
      }),
    });

    const result = await rejectBrandRequest(
      requestId,
      "Sudah ada di katalog",
      { from } as unknown as Parameters<typeof rejectBrandRequest>[2],
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.request.status).toBe("rejected");
      expect(result.request.admin_notes).toBe("Sudah ada di katalog");
    }
  });
});
