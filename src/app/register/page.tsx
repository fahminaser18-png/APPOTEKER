import type { Metadata } from "next";
import { AuthWorkspace } from "@/components/auth/AuthWorkspace";

export const metadata: Metadata = {
  title: "Daftar Akun Baru",
  description:
    "Buat akun Appoteker untuk mengakses katalog obat dan fitur AI kefarmasian dengan kuota harian per fitur.",
  robots: { index: false, follow: false },
};

interface RegisterPageProps {
  searchParams: Promise<{ next?: string; error?: string }>;
}

export default async function RegisterPage({
  searchParams,
}: RegisterPageProps) {
  const params = await searchParams;

  return (
    <AuthWorkspace
      mode="register"
      nextPath={typeof params.next === "string" ? params.next : null}
      initialErrorCode={typeof params.error === "string" ? params.error : null}
    />
  );
}
