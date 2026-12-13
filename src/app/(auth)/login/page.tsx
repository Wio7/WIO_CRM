"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { safeNextPath } from "@/lib/app-paths";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

// `useSearchParams` opts the component out of static prerendering
// unless it sits under a Suspense boundary. We split the form into
// a child component so the outer page can prerender the chrome
// (background, card frame) while the form hydrates with the query
// string on the client.
// Supabase answers in English, and "Invalid login credentials" also
// covers an account that exists without a password (invited by email).
function mensajeDeError(mensaje: string): string {
  if (/invalid login credentials/i.test(mensaje)) {
    return "Correo o contraseña incorrectos. Si te invitaron por correo y aún no creaste tu contraseña, usa «¿Olvidaste tu contraseña?».";
  }
  if (/email not confirmed/i.test(mensaje)) {
    return "Aún no confirmaste tu correo. Abre el enlace que te enviamos y vuelve a intentarlo.";
  }
  return mensaje;
}

// Set by /auth/callback when an email link couldn't open the session here.
const AVISOS: Record<string, string> = {
  confirmado: "Tu correo quedó confirmado. Inicia sesión para continuar.",
  enlace: "Ese enlace ya se usó o venció. Inicia sesión o pide uno nuevo.",
  reset: "Abre el enlace en el mismo navegador donde pediste cambiar la contraseña, o pide uno nuevo.",
};

const CUENTA_DESACTIVADA =
  "Esta cuenta ha cerrado sesión por falta de suscripción o acuerdo con el dueño.";

// La RLS esconde la cuenta inactiva a sus miembros; la ruta la lee en el servidor.
async function cuentaDesactivada(): Promise<boolean> {
  try {
    const res = await fetch("/api/cuenta/estado", { cache: "no-store" });
    if (!res.ok) return false;
    const cuerpo = (await res.json()) as { activa?: boolean };
    return cuerpo.activa === false;
  } catch {
    return false;
  }
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const searchParams = useSearchParams();
  // Forwarded from `/join/<token>` when the visitor already has an
  // account. After a successful sign-in we send them to the join
  // page to accept rather than to /dashboard.
  const inviteToken = searchParams.get("invite");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [desactivada, setDesactivada] = useState(
    searchParams.get("aviso") === "desactivada",
  );
  const router = useRouter();
  const supabase = createClient();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setDesactivada(false);
    setLoading(true);

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      setError(mensajeDeError(error.message));
      setLoading(false);
      return;
    }

    if (inviteToken) {
      router.push(`/join/${encodeURIComponent(inviteToken)}`);
    } else {
      const { data: admin, error: adminError } = await supabase
        .from("platform_admins")
        .select("visiting_account_id")
        .eq("user_id", data.user.id)
        .maybeSingle();
      if (adminError) {
        setError("No se pudo verificar la cuenta de acceso. Vuelve a intentarlo.");
        setLoading(false);
        return;
      }
      if (!admin && (await cuentaDesactivada())) {
        await supabase.auth.signOut();
        setDesactivada(true);
        setLoading(false);
        return;
      }
      const destination = admin
        ? (admin.visiting_account_id === null ? "/saas-owner" : "/dashboard")
        : safeNextPath(searchParams.get("next"));
      window.location.assign(destination);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-4 flex items-center justify-center">
            <img src="/logo.png" alt="Wio Suite" className="h-16 w-auto object-contain rounded-lg" />
          </div>
          <CardTitle className="text-xl text-foreground">
            {inviteToken ? "Inicia sesión para aceptar" : "Bienvenido de nuevo"}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {inviteToken
              ? "Inicia sesión y te llevaremos a la invitación."
              : "Inicia sesión en tu cuenta"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="flex flex-col gap-4">
            {!error && AVISOS[searchParams.get("aviso") ?? ""] && (
              <div className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-foreground">
                {AVISOS[searchParams.get("aviso") ?? ""]}
              </div>
            )}
            {error && (
              <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="email" className="text-muted-foreground">
                Correo Electrónico
              </Label>
              <Input
                id="email"
                type="email"
                placeholder="usuario@ejemplo.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password" className="text-muted-foreground">
                  Contraseña
                </Label>
                <Link
                  href="/forgot-password"
                  className="text-sm text-primary hover:text-primary/80"
                >
                  ¿Olvidaste tu contraseña?
                </Link>
              </div>
              <Input
                id="password"
                type="password"
                placeholder="Ingresa tu contraseña"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="mt-2 h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? "Iniciando sesión..." : "Iniciar Sesión"}
            </Button>

            {desactivada && (
              <p
                role="alert"
                className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-center text-sm text-red-400"
              >
                {CUENTA_DESACTIVADA}
              </p>
            )}
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            ¿No tienes una cuenta?{" "}
            <Link
              href={
                inviteToken
                  ? `/signup?invite=${encodeURIComponent(inviteToken)}`
                  : "/signup"
              }
              className="text-primary hover:text-primary/80"
            >
              Crear cuenta
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
