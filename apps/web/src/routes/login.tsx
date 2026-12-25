import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import {
  isLocalAnonymousAuthAllowed,
  isNeonManagedAuthClientEnabled,
} from "@/lib/auth/auth-mode"
import { signIn, signUp, useSession } from "@/lib/auth/use-auth"
import {
  LoginPage,
  LoginPageLoading,
} from "@workspace/hax-design/components/fleet-pi/auth/login-page"
import {
  applyThemePreference,
  readStoredThemePreference,
} from "@workspace/hax-design/lib/canvas-utils"

export const Route = createFileRoute("/login")({ component: LoginRoute })

async function handleGoogleSignIn() {
  await signIn.social({
    provider: "google",
    callbackURL: "/",
  })
}

function LoginRoute() {
  const navigate = useNavigate()
  const { data: session, isPending: sessionLoading } = useSession()
  const oauthOnly = isNeonManagedAuthClientEnabled()
  const [mode, setMode] = useState<"signin" | "signup">("signin")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [name, setName] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const preference = readStoredThemePreference()
    applyThemePreference(preference)

    if (preference !== "system") return undefined
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const handleChange = () => applyThemePreference("system")
    media.addEventListener("change", handleChange)
    return () => media.removeEventListener("change", handleChange)
  }, [])

  useEffect(() => {
    if (session) {
      void navigate({ to: "/" })
    }
  }, [session, navigate])

  if (sessionLoading || session) {
    return <LoginPageLoading />
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)

    try {
      if (mode === "signup") {
        const { error: signUpError } = await signUp.email({
          email,
          password,
          name: name || email.split("@")[0],
        })
        if (signUpError) {
          setError(signUpError.message ?? "Sign up failed")
          return
        }
        toast.success("Account created")
      } else {
        const { error: signInError } = await signIn.email({
          email,
          password,
        })
        if (signInError) {
          setError(signInError.message ?? "Sign in failed")
          return
        }
      }
      void navigate({ to: "/" })
    } finally {
      setLoading(false)
    }
  }

  async function handleOAuthSignIn() {
    setError(null)
    setLoading(true)
    try {
      await handleGoogleSignIn()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not start Google sign-in."
      )
      setLoading(false)
    }
  }

  return (
    <LoginPage
      mode={oauthOnly ? "signin" : mode}
      oauthOnly={oauthOnly}
      email={email}
      password={password}
      name={name}
      loading={loading}
      error={error}
      title={oauthOnly || mode === "signin" ? "Sign in" : "Create account"}
      subtitle={
        oauthOnly
          ? "Sign in with Google to continue"
          : mode === "signin"
            ? "Sign in to your account"
            : "Create a new account to get started"
      }
      submitLabel={mode === "signin" ? "Sign in" : "Create account"}
      loadingLabel="Please wait..."
      googleButtonLabel="Continue with Google"
      toggleModeLabel={
        mode === "signin"
          ? "Don't have an account? Sign up"
          : "Already have an account? Sign in"
      }
      onModeChange={(nextMode) => {
        setMode(nextMode)
        setError(null)
      }}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onNameChange={setName}
      onEmailSubmit={handleEmailSubmit}
      onGoogleSignIn={handleOAuthSignIn}
      onContinueWithoutAuth={
        !oauthOnly && isLocalAnonymousAuthAllowed()
          ? () => void navigate({ to: "/" })
          : undefined
      }
    />
  )
}
