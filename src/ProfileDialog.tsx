import { useState, type FormEvent } from 'react'
import { updateProfile } from 'firebase/auth'
import { doc, serverTimestamp, setDoc } from 'firebase/firestore'
import { X } from 'lucide-react'
import { auth, firestore } from './firebase'
import type { UserProfile } from './AuthScreen'

export default function ProfileDialog({ profile, onClose, onSaved }: { profile: UserProfile; onClose: () => void; onSaved: (profile: UserProfile) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!auth?.currentUser || !firestore) return
    const values = new FormData(event.currentTarget)
    const updated = { ...profile, displayName: String(values.get('displayName') ?? '').trim(), organization: String(values.get('organization') ?? '').trim(), jobTitle: String(values.get('jobTitle') ?? '').trim() }
    setBusy(true)
    setError('')
    try {
      await updateProfile(auth.currentUser, { displayName: updated.displayName })
      await setDoc(doc(firestore, 'users', profile.uid), { displayName: updated.displayName, organization: updated.organization, jobTitle: updated.jobTitle, updatedAt: serverTimestamp() }, { merge: true })
      onSaved(updated)
      onClose()
    } catch {
      setError('Could not save your profile. Check Firestore rules and try again.')
    } finally { setBusy(false) }
  }

  return <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="dialog-panel" role="dialog" aria-modal="true" aria-labelledby="profile-title"><div className="dialog-heading"><div><span className="eyebrow">ACCOUNT</span><h2 id="profile-title">Your profile</h2></div><button className="icon-button" aria-label="Close profile" onClick={onClose}><X size={18} /></button></div><form className="data-form" onSubmit={(event) => void submit(event)}><label className="field">Full name<input name="displayName" defaultValue={profile.displayName} autoComplete="name" required minLength={2} maxLength={100} /></label><label className="field">Email<input value={profile.email} readOnly /></label><label className="field">Organization<input name="organization" defaultValue={profile.organization} maxLength={160} /></label><label className="field">Job title<input name="jobTitle" defaultValue={profile.jobTitle} maxLength={100} /></label><label className="field">Access role<input value={profile.role === 'admin' ? 'Administrator' : 'Standard user'} readOnly /></label>{error && <p className="auth-error">{error}</p>}<div className="dialog-actions"><button className="button secondary" type="button" onClick={onClose}>Cancel</button><button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button></div></form></section></div>
}