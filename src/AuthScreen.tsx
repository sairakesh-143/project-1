import { useState, type FormEvent } from 'react'
import { createUserWithEmailAndPassword, sendPasswordResetEmail, signInWithEmailAndPassword, updateProfile } from 'firebase/auth'
import { doc, serverTimestamp, setDoc } from 'firebase/firestore'
import { ArrowRight, HeartPulse, LoaderCircle, LockKeyhole, Mail } from 'lucide-react'
import { auth, firebaseConfigured, firestore } from './firebase'

export type UserProfile = {
  uid: string
  email: string
  displayName: string
  organization: string
  jobTitle: string
  role: 'user' | 'admin'
}

export default function AuthScreen() {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!auth || !firestore) {
      setError('Firebase is not configured. Check the VITE_FIREBASE values and restart the frontend.')
      return
    }
    const form = event.currentTarget
    const values = new FormData(form)
    const email = String(values.get('email') ?? '').trim().toLowerCase()
    const password = String(values.get('password') ?? '')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (mode === 'register') {
        const displayName = String(values.get('displayName') ?? '').trim()
        const credential = await createUserWithEmailAndPassword(auth, email, password)
        await updateProfile(credential.user, { displayName })
        await setDoc(doc(firestore, 'users', credential.user.uid), {
          uid: credential.user.uid,
          email: credential.user.email ?? email,
          displayName,
          organization: String(values.get('organization') ?? '').trim(),
          jobTitle: String(values.get('jobTitle') ?? '').trim(),
          role: 'user',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      } else {
        await signInWithEmailAndPassword(auth, email, password)
      }
    } catch (reason) {
      const code = typeof reason === 'object' && reason && 'code' in reason ? String(reason.code) : ''
      setError(authMessage(code))
    } finally {
      setBusy(false)
    }
  }

  async function resetPassword() {
    if (!auth) return
    const email = (document.querySelector<HTMLInputElement>('#login-email')?.value ?? '').trim()
    if (!email) {
      setError('Enter your email address first.')
      return
    }
    try {
      await sendPasswordResetEmail(auth, email)
      setNotice('Password reset email sent.')
      setError('')
    } catch (reason) {
      const code = typeof reason === 'object' && reason && 'code' in reason ? String(reason.code) : ''
      setError(authMessage(code))
    }
  }

  return <main className="auth-shell"><section className="auth-aside"><a className="brand auth-brand" href="/"><span className="brand-mark"><HeartPulse size={22} /></span><span><strong>MediStock</strong><small>SUPPLY INTELLIGENCE</small></span></a><div className="auth-message"><span className="eyebrow">MEDICINE SUPPLY NETWORK</span><h1>Make every stock decision accountable.</h1><p>Sign in to your facility network to review actual inventory, record usage, and assess supply decisions.</p></div><div className="auth-aside-footer"><ShieldCheckIcon /> Data access is limited to authenticated users.</div></section><section className="auth-main"><div className="auth-card"><div className="auth-card-heading"><span className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : 'NEW NETWORK USER'}</span><h2>{mode === 'login' ? 'Sign in' : 'Create your account'}</h2><p>{mode === 'login' ? 'Use your Firebase account to continue.' : 'Your profile is saved to the project’s Firestore database.'}</p></div>{!firebaseConfigured && <div className="auth-error">Firebase web configuration is missing. Add the provided values to `.env.local` and restart Vite.</div>}{error && <div className="auth-error" role="alert">{error}</div>}{notice && <div className="auth-notice" role="status">{notice}</div>}<form className="auth-form" onSubmit={(event) => void submit(event)}>{mode === 'register' && <><label className="field">Full name<input name="displayName" autoComplete="name" required minLength={2} maxLength={100} /></label><label className="field">Organization<input name="organization" autoComplete="organization" maxLength={160} /></label><label className="field">Job title<input name="jobTitle" autoComplete="organization-title" maxLength={100} /></label></>}<label className="field">Email address<span className="auth-input"><Mail size={15} /><input id="login-email" name="email" type="email" autoComplete="email" required /></span></label><label className="field">Password<span className="auth-input"><LockKeyhole size={15} /><input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={6} required /></span></label>{mode === 'login' && <button className="auth-forgot" type="button" onClick={() => void resetPassword()}>Reset password</button>}<button className="button primary auth-submit" disabled={busy || !firebaseConfigured}>{busy ? <LoaderCircle className="spin" size={16} /> : null}{mode === 'login' ? 'Sign in' : 'Create account'}<ArrowRight size={16} /></button></form><p className="auth-switch">{mode === 'login' ? 'New to this workspace?' : 'Already registered?'} <button onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); setNotice('') }}>{mode === 'login' ? 'Create account' : 'Sign in'}</button></p><p className="auth-privacy">New accounts receive standard-user access. Administrator access is granted separately by an authorized Firebase project operator.</p></div></section></main>
}

function authMessage(code: string) {
  const messages: Record<string, string> = {
    'auth/email-already-in-use': 'An account already uses this email. Sign in instead.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/weak-password': 'Use a password with at least 6 characters.',
    'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
    'auth/operation-not-allowed': 'Email/password sign-in is disabled in Firebase Authentication settings.',
    'permission-denied': 'Firestore denied this profile operation. Deploy the project Firestore rules.',
  }
  return messages[code] ?? 'Authentication failed. Check Firebase setup and try again.'
}

function ShieldCheckIcon() {
  return <span aria-hidden="true">Protected profile and private inventory access</span>
}