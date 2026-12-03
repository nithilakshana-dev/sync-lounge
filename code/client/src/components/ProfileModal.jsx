import { useEffect, useRef, useState } from 'react';
import {
  X,
  Copy,
  Check,
  User,
  Lock,
  Palette,
  ShieldCheck,
  Calendar,
} from 'lucide-react';
import { getErrorMessage, requestJson } from '../lib/api';

export default function ProfileModal({
  currentUser,
  onClose,
  onUpdateUser,
  onPreviewTheme,
  apiUrl,
}) {
  const [username, setUsername] = useState(currentUser.username || '');
  const [bio, setBio] = useState(currentUser.bio || '');
  const [theme, setTheme] = useState(currentUser.theme || 'dark');
  const [copied, setCopied] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [statusMsg, setStatusMsg] = useState({ type: '', text: '' });
  const [saving, setSaving] = useState(false);
  const [profileErrors, setProfileErrors] = useState({});
  const [passwordAttempted, setPasswordAttempted] = useState(false);
  const [toast, setToast] = useState('');
  const modalRef = useRef(null);
  const toastTimerRef = useRef(null);

  const passwordRequirements = [
    { id: 'password-min', text: 'At least 6 characters', met: newPassword.length >= 6 },
    { id: 'password-max', text: 'No more than 128 characters', met: newPassword.length <= 128 },
    { id: 'password-match', text: 'Passwords match', met: Boolean(newPassword) && newPassword === confirmPassword },
  ];
  const passwordValid = passwordRequirements.every((requirement) => requirement.met) &&
    (currentUser.is_guest || Boolean(currentPassword));

  const handleCopyId = () => {
    navigator.clipboard.writeText(currentUser.username);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSelectTheme = (selectedTheme) => {
    setTheme(selectedTheme);
    if (onPreviewTheme) {
      onPreviewTheme(selectedTheme);
    }
  };

  const handleCancelAndClose = () => {
    clearTimeout(toastTimerRef.current);
    if (onPreviewTheme) {
      onPreviewTheme(currentUser.theme || 'dark');
    }
    onClose();
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    const errors = {};
    if (username.trim().length < 3 || username.trim().length > 20) {
      errors.username = 'Username must be 3–20 characters.';
    }
    if (bio.length > 160) {
      errors.bio = 'Bio must be 160 characters or fewer.';
    }
    setProfileErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setSaving(true);
    setStatusMsg({ type: '', text: '' });

    try {
      const data = await requestJson(
        `${apiUrl}/api/users/${currentUser.id}/profile`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, bio, theme }),
        },
        { context: 'api' }
      );

      onUpdateUser(data);
      if (onPreviewTheme) onPreviewTheme(null);
      setToast('Profile saved successfully.');
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setToast(''), 3000);
    } catch (err) {
      setStatusMsg({ type: 'error', text: getErrorMessage(err, 'api') });
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordReset = async (e) => {
    e.preventDefault();
    setStatusMsg({ type: '', text: '' });
    setPasswordAttempted(true);

    if (!passwordValid) {
      setStatusMsg({
        type: 'error',
        text: !currentUser.is_guest && !currentPassword
          ? 'Enter your current password.'
          : 'Meet each password requirement before updating.',
      });
      return;
    }

    setSaving(true);
    try {
      await requestJson(
        `${apiUrl}/api/users/${currentUser.id}/password`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword, newPassword }),
        },
        { context: 'api' }
      );

      onUpdateUser({ ...currentUser, is_guest: false });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setStatusMsg({
        type: 'success',
        text: 'Password updated! Account secured.',
      });
    } catch (err) {
      setStatusMsg({ type: 'error', text: getErrorMessage(err, 'api') });
    } finally {
      setSaving(false);
    }
  };

  const joinedDate = currentUser.created_at
    ? new Date(currentUser.created_at).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'Today';

  useEffect(() => {
    const modal = modalRef.current;
    const previousFocus = document.activeElement;
    const getFocusableElements = () => Array.from(
      modal?.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ) || []
    );
    getFocusableElements()[0]?.focus();

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleCancelAndClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusableElements();
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      clearTimeout(toastTimerRef.current);
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleCancelAndClose();
      }}
    >
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 top-4 z-[60] rounded-xl border border-emerald-500/30 bg-zinc-900 px-4 py-3 text-sm text-emerald-300 shadow-xl"
        >
          {toast}
        </div>
      )}
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-settings-heading"
        className="w-full max-w-lg bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] text-zinc-100"
      >
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between">
          <h2 id="account-settings-heading" className="text-lg font-semibold">
            Account & Settings
          </h2>
          <button
            onClick={handleCancelAndClose}
            aria-label="Close modal"
            title="Close modal"
            className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          {statusMsg.text && (
            <div
              role={statusMsg.type === 'error' ? 'alert' : 'status'}
              className={`px-4 py-3 rounded-xl text-xs font-medium border ${
                statusMsg.type === 'success'
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                  : 'bg-red-500/10 text-red-400 border-red-500/20'
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-full bg-emerald-500/15 text-emerald-400 flex items-center justify-center font-bold text-lg">
                {currentUser.username[0].toUpperCase()}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-zinc-100">
                    {currentUser.username}
                  </span>
                  <span className="text-xs text-zinc-500">
                    #{currentUser.tag_code}
                  </span>
                  <button
                    onClick={handleCopyId}
                    title="Copy Username"
                    aria-label={copied ? 'Username copied' : 'Copy username'}
                    className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-emerald-400 transition cursor-pointer"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-3 text-xs text-zinc-500 mt-1">
                  <span className="flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    {currentUser.is_guest ? 'Guest Account' : 'Verified Account'}
                  </span>
                  <span className="flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5" />
                    Joined {joinedDate}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {currentUser.is_guest && (
            <section className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-4">
              <h3 className="text-sm font-semibold text-amber-300">
                Guest Session (temporary) — Save as Permanent Account
              </h3>
              <p className="mt-1 text-xs text-zinc-400">
                Set a password below to keep access to this account after this browser session.
              </p>
            </section>
          )}

          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <User className="w-3.5 h-3.5" />
              Profile & Appearance
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Unique Username
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                aria-label="Unique username"
                aria-invalid={Boolean(profileErrors.username)}
                aria-describedby="profile-username-error"
                maxLength={20}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
              <p
                id="profile-username-error"
                className="mt-1 min-h-4 text-xs text-red-400"
                aria-live="polite"
              >
                {profileErrors.username || ''}
              </p>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Status / Bio
              </label>
              <input
                type="text"
                placeholder="Listening to late night lo-fi..."
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                aria-label="Status or bio"
                aria-invalid={Boolean(profileErrors.bio)}
                aria-describedby="profile-bio-error"
                maxLength={160}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
              <p
                id="profile-bio-error"
                className="mt-1 min-h-4 text-xs text-red-400"
                aria-live="polite"
              >
                {profileErrors.bio || ''}
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="flex items-center gap-1.5 text-xs text-zinc-400">
                  <Palette className="w-3.5 h-3.5" />
                  App Theme (Click to Preview)
                </label>
                {theme !== (currentUser.theme || 'dark') && (
                  <span className="text-[11px] text-amber-400">
                    Previewing — click Confirm to save
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'dark', label: 'Zinc Dark' },
                  { id: 'midnight', label: 'Midnight OLED' },
                  { id: 'light', label: 'Clean Light' },
                ].map((opt) => (
                  <button
                    type="button"
                    key={opt.id}
                    onClick={() => handleSelectTheme(opt.id)}
                    className={`py-2.5 px-3 rounded-xl text-xs font-medium border transition cursor-pointer ${
                      theme === opt.id
                        ? 'bg-emerald-500/15 border-emerald-500 text-emerald-400'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              {theme !== (currentUser.theme || 'dark') && (
                <button
                  type="button"
                  onClick={() => handleSelectTheme(currentUser.theme || 'dark')}
                  className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium transition cursor-pointer"
                >
                  Reset
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                aria-busy={saving}
                className="flex-1 bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold py-2.5 rounded-xl text-sm transition cursor-pointer"
              >
                {saving ? 'Saving...' : 'Confirm & Save Profile'}
              </button>
            </div>
          </form>

          <hr className="border-zinc-700" aria-hidden="true" />

          <section aria-labelledby="security-heading" className="space-y-4">
            <div>
              <h3
                id="security-heading"
                className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200"
              >
                <Lock className="w-3.5 h-3.5" />
                Security
              </h3>
              <p className="mt-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
                Use a unique password and never share it. Security changes are saved immediately.
              </p>
            </div>

            <form onSubmit={handlePasswordReset} className="space-y-3">
              <h4 className="text-sm font-medium text-zinc-100">
                {currentUser.is_guest ? 'Set Account Password' : 'Update Password'}
              </h4>

              {!currentUser.is_guest && (
                <div>
                  <label htmlFor="current-password" className="mb-1 block text-xs text-zinc-400">
                    Current password
                  </label>
                  <input
                    id="current-password"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    aria-invalid={passwordAttempted && !currentPassword}
                    aria-describedby="current-password-error"
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                  <p id="current-password-error" className="mt-1 min-h-4 text-xs text-red-400">
                    {passwordAttempted && !currentPassword ? 'Enter your current password.' : ''}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="new-password" className="mb-1 block text-xs text-zinc-400">
                    New password
                  </label>
                  <input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    aria-invalid={passwordAttempted && !passwordRequirements[0].met}
                    aria-describedby="password-requirements"
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label htmlFor="confirm-password" className="mb-1 block text-xs text-zinc-400">
                    Confirm new password
                  </label>
                  <input
                    id="confirm-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    aria-invalid={Boolean(confirmPassword) && newPassword !== confirmPassword}
                    aria-describedby="confirm-password-error"
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                  <p id="confirm-password-error" className="mt-1 min-h-4 text-xs text-red-400">
                    {confirmPassword && newPassword !== confirmPassword
                      ? 'Passwords do not match.'
                      : ''}
                  </p>
                </div>
              </div>

              <ul
                id="password-requirements"
                aria-label="Password requirements"
                className="space-y-1 text-xs"
              >
                {passwordRequirements.map(({ id, text, met }) => (
                  <li
                    key={id}
                    className={met ? 'text-emerald-400' : 'text-zinc-400'}
                  >
                    <span aria-hidden="true" className="mr-2">{met ? '✓' : '○'}</span>
                    {text}
                  </li>
                ))}
              </ul>

              <button
                type="submit"
                disabled={saving || !passwordValid}
                aria-busy={saving}
                aria-describedby="password-disabled-help"
                className="w-full bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 font-medium py-2.5 rounded-xl text-sm transition cursor-pointer"
              >
                {saving ? 'Updating...' : 'Update Password'}
              </button>
              <p id="password-disabled-help" className="sr-only">
                Meet all password requirements to enable Update Password.
              </p>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}