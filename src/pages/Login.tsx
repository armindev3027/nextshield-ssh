import React, { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { useTheme } from '../contexts/ThemeContext';
import { useApp } from '../contexts/AppContext';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, Shield, Lock, User as UserIcon, Moon, Sun, Globe, ArrowRight, KeyRound, AlertTriangle } from 'lucide-react';

export function Login() {
  const { t, lang, setLang } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const { authStatus, authLoading, currentUser, settings, login, bootstrapAdmin } = useApp();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(false);

  const isBootstrap = Boolean(authStatus?.needsBootstrap);
  const isInsecureHttp =
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

  useEffect(() => {
    if (currentUser) {
      navigate(currentUser.role === 'admin' ? '/admin' : '/client', { replace: true });
    }
  }, [currentUser, navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (isBootstrap && password !== confirmPassword) {
      setError(t('auth.mismatch'));
      return;
    }

    setSubmitting(true);
    try {
      if (isBootstrap) {
        await bootstrapAdmin(username.trim(), password);
        navigate('/admin', { replace: true });
      } else {
        const user = await login(username.trim(), password);
        navigate(user.role === 'admin' ? '/admin' : '/client', { replace: true });
      }
    } catch (err: any) {
      if (!isBootstrap) {
        if (err?.status === 429) {
          setError(
            lang === 'fa'
              ? 'تعداد تلاش‌های ورود بیش از حد مجاز است. لطفاً چند دقیقه صبر کنید.'
              : 'Too many login attempts. Please wait a few minutes.'
          );
        } else if (err?.status === 403 && err?.message) {
          setError(err.message);
        } else if (err?.status === 0 || (err?.status && err.status >= 500)) {
          setError(
            lang === 'fa'
              ? 'امکان برقراری ارتباط با سرویس وجود ندارد. لحظاتی بعد دوباره تلاش کنید.'
              : 'Service temporarily unavailable. Please try again shortly.'
          );
        } else {
          setError(
            lang === 'fa'
              ? 'نام کاربری یا رمز عبور نادرست است.'
              : 'Invalid username or password.'
          );
        }
      } else {
        setError(
          err?.message ||
            (lang === 'fa' ? 'راه‌اندازی حساب با خطا مواجه شد.' : 'Setup could not be completed.')
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const brandName =
    lang === 'fa' ? settings.panelNameFa || settings.panelName : settings.panelName;
  const brandSub =
    lang === 'fa' ? settings.panelSubtitleFa || settings.panelSubtitle : settings.panelSubtitle;

  return (
    <div className="min-h-dvh bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-50 grid grid-cols-1 lg:grid-cols-2">
      {/* Form Column */}
      <div className="flex flex-col justify-between p-5 sm:p-10 lg:p-12">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="size-10 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0">
              <Shield className="w-4 h-4" />
            </div>
            <span className="font-semibold text-base tracking-tight truncate">
              {brandName}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLang(lang === 'en' ? 'fa' : 'en')}
              className="h-10 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors inline-flex items-center gap-1.5"
              aria-label={t('common.switchLanguage')}
            >
              <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{lang === 'en' ? 'فارسی' : 'EN'}</span>
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="h-10 w-10 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors inline-flex items-center justify-center"
              title={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
              aria-label={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <div className="w-full max-w-md mx-auto my-9 sm:px-5">
          {authLoading ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-7 w-48 bg-zinc-200 dark:bg-zinc-800 rounded" />
              <div className="h-4 max-w-72 bg-zinc-100 dark:bg-zinc-900 rounded" />
              <div className="h-11 w-full bg-zinc-100 dark:bg-zinc-900 rounded-lg mt-6" />
              <div className="h-11 w-full bg-zinc-100 dark:bg-zinc-900 rounded-lg" />
            </div>
          ) : (
            <>
              <div className="mb-7">
                <h1 className="text-3xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 text-balance">
                  {isBootstrap ? t('auth.setup.title') : t('auth.title')}
                </h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-2 leading-relaxed">
                  {isBootstrap ? t('auth.setup.subtitle') : t('auth.subtitle')}
                </p>
              </div>

              {isInsecureHttp && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300 flex items-start gap-2.5 text-xs leading-relaxed"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold text-amber-900 dark:text-amber-200">
                      {t('login.httpWarningTitle')}
                    </p>
                    <p>{t('login.httpWarningDesc')}</p>
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                {error && (
                  <div role="alert" className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-sm">
                    {error}
                  </div>
                )}

                <div className="space-y-1.5">
                  <label htmlFor="login-username" className="text-sm font-medium text-zinc-700 dark:text-zinc-300 block">
                    {t('auth.username')}
                  </label>
                  <div className="relative">
                    <UserIcon className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
                    <input
                      id="login-username"
                      type="text"
                      value={username}
                      onChange={e => setUsername(e.target.value)}
                      autoComplete="username"
                      dir={username ? 'ltr' : 'auto'}
                      required
                      placeholder={isBootstrap ? 'admin' : t('auth.username.placeholder')}
                      className={`w-full h-12 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl px-11 text-base text-zinc-900 dark:text-zinc-50 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors ${
                        username ? 'font-mono' : ''
                      }`}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="login-password" className="text-sm font-medium text-zinc-700 dark:text-zinc-300 block">
                    {t('auth.password')}
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
                    <input
                      id="login-password"
                      type={visible ? 'text' : 'password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      autoComplete={isBootstrap ? 'new-password' : 'current-password'}
                      dir={password ? 'ltr' : 'auto'}
                      required
                      minLength={isBootstrap ? 6 : 4}
                      placeholder={t('auth.password.placeholder')}
                      className={`w-full h-12 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl px-11 text-base text-zinc-900 dark:text-zinc-50 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors ${
                        password ? 'font-mono' : ''
                      }`}
                    />
                    <button type="button" onClick={() => setVisible(v => !v)}
                      aria-label={visible ? (lang === 'fa' ? 'پنهان کردن رمز' : 'Hide password') : (lang === 'fa' ? 'نمایش رمز' : 'Show password')}
                      className="absolute top-1/2 -translate-y-1/2 end-1 grid place-items-center size-10 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                      {visible ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
                    </button>
                  </div>
                </div>

                {isBootstrap && (
                  <div className="space-y-1.5">
                    <label htmlFor="login-confirm-password" className="text-sm font-medium text-zinc-700 dark:text-zinc-300 block">
                      {t('auth.confirmPassword')}
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
                      <input
                        id="login-confirm-password"
                        type="password"
                        value={confirmPassword}
                        onChange={e => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                        dir={confirmPassword ? 'ltr' : 'auto'}
                        required
                        minLength={6}
                        placeholder={t('auth.password.placeholder')}
                        className={`w-full h-12 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl px-11 text-base text-zinc-900 dark:text-zinc-50 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors ${
                          confirmPassword ? 'font-mono' : ''
                        }`}
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-12 mt-2 bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-300 dark:text-zinc-950 dark:hover:bg-emerald-200 disabled:opacity-60 text-white font-semibold text-base rounded-xl transition-colors inline-flex items-center justify-center gap-2"
                >
                  <span>{submitting ? (lang === 'fa' ? 'کمی صبر کنید…' : 'Please wait…') : isBootstrap ? t('auth.setup.submit') : t('auth.login')}</span>
                  <ArrowRight className="w-4 h-4 rtl:rotate-180" />
                </button>
              </form>
              {!isBootstrap && (
                <details className="mt-5 text-sm text-zinc-600 dark:text-zinc-300">
                  <summary className="py-2 font-medium">{lang === 'fa' ? 'لینک اشتراک دارید؟' : 'Already have a subscription link?'}</summary>
                  <p className="leading-7">{lang === 'fa'
                    ? 'برای اتصال، همان لینک شخصی را در مرورگر باز کنید. راهنمای نصب و اتصال داخل آن است و نیازی به ورود ندارید.'
                    : 'Open your private link in a browser for the setup guide. No sign-in is required.'}</p>
                </details>
              )}
            </>
          )}
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-500">
          {t('auth.footer')}
        </p>
      </div>

      <aside className="subscription-banner m-5 ms-0 rounded-[2rem] hidden lg:flex flex-col justify-center items-center text-white p-10">
        <svg viewBox="0 0 500 400" aria-hidden="true" className="w-full max-w-lg">
          <defs>
            <linearGradient id="shell" x2="0.8" y2="1">
              <stop stopColor="#abffdf" />
              <stop offset=".46" stopColor="#42dcb1" />
              <stop offset="1" stopColor="#0b716b" />
            </linearGradient>
            <radialGradient id="glow">
              <stop stopColor="#56ecc8" stopOpacity=".35" />
              <stop offset="1" stopColor="#56ecc8" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="250" cy="200" r="190" fill="url(#glow)" />
          {[-28, 28, 90].map(angle => (
            <g key={angle} transform={'rotate(' + angle + ' 250 200)'}>
              <ellipse cx="250" cy="200" rx="186" ry="98" stroke="#87efd9" fill="none" strokeOpacity=".36" />
              <circle cx="436" cy="200" r="11" fill="#79edcf" fillOpacity=".2" />
              <circle cx="436" cy="200" r="4" fill="#bcffe8" />
              <circle cx="64" cy="200" r="4" fill="#bcffe8" />
            </g>
          ))}
          <path d="M250 113 Q284 136 322 143 V194 Q322 249 250 291 Q178 249 178 194 V143 Q216 136 250 113Z" fill="url(#shell)" stroke="#bfffee" strokeWidth="1.5" />
          <path d="M250 125 Q279 145 311 151 V194 Q311 244 250 278 Q189 244 189 194 V151 Q221 145 250 125Z" fill="#102e39" />
          <path d="M220 198 L242 220 L284 174" stroke="url(#shell)" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
        <h2 className="text-2xl font-bold text-center leading-relaxed text-balance max-w-md">{brandSub || brandName}</h2>
      </aside>
    </div>
  );
}
