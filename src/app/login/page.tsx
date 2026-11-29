import type { Metadata } from "next";
import { AuthWorkspace } from "@/components/auth/AuthWorkspace";
import { AppShell } from "@/components/layout/AppShell";

export const metadata: Metadata = {
  title: "Masuk Akun",
  description:
    "Masuk ke akun Appoteker untuk menggunakan kuota percobaan fitur AI atau mengakses panel Admin.",
  robots: { index: false, follow: false },
};

interface LoginPageProps {
  searchParams: Promise<{ next?: string; error?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;

  return (
    <AppShell mainClassName="gap-6">
      <AuthWorkspace
        mode="login"
        nextPath={typeof params.next === "string" ? params.next : null}
        initialErrorCode={
          typeof params.error === "string" ? params.error : null
        }
      />
    </AppShell>
  );
}
