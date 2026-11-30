import type { Metadata } from "next";
import { AuthWorkspace } from "@/components/auth/AuthWorkspace";

export const metadata: Metadata = {
  title: "Masuk Akun",
  description:
    "Masuk ke akun Appoteker untuk mengakses pusat informasi obat, monografi klinis, dan fitur AI kefarmasian.",
  robots: { index: false, follow: false },
};

interface LoginPageProps {
  searchParams: Promise<{ next?: string; error?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;

  return (
    <AuthWorkspace
      mode="login"
      nextPath={typeof params.next === "string" ? params.next : null}
      initialErrorCode={typeof params.error === "string" ? params.error : null}
    />
  );
}
