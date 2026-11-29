import type { Metadata } from "next";
import { AuthWorkspace } from "@/components/auth/AuthWorkspace";
import { AppShell } from "@/components/layout/AppShell";

export const metadata: Metadata = {
  title: "Daftar Akun Baru",
  description:
    "Buat akun Appoteker untuk mendapatkan 3x kuota percobaan fitur AI kefarmasian secara gratis.",
  robots: { index: false, follow: false },
};

interface RegisterPageProps {
  searchParams: Promise<{ next?: string; error?: string }>;
}

export default async function RegisterPage({ searchParams }: RegisterPageProps) {
  const params = await searchParams;

  return (
    <AppShell mainClassName="gap-6">
      <AuthWorkspace
        mode="register"
        nextPath={typeof params.next === "string" ? params.next : null}
        initialErrorCode={
          typeof params.error === "string" ? params.error : null
        }
      />
    </AppShell>
  );
}
