import React, { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { useTheme } from '../contexts/ThemeContext';
import { useApp } from '../contexts/AppContext';
import { useNavigate } from 'react-router-dom';
import { Shield, Lock, User as UserIcon, Moon, Sun, Globe, ArrowRight, KeyRound, AlertTriangle } from 'lucide-react';
import heroBackdrop from '../assets/images/nexus_network_mesh_1796664315828.jpg';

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
  const [imgFailed, setImgFailed] = useState(false);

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
    <div className="min-h-screen bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-50 grid grid-cols-1 lg:grid-cols-12">
      {/* Form Column */}
      <div className="lg:col-span-5 flex flex-col justify-between p-6 sm:p-10 lg:p-12">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Shield className="w-4 h-4" />
            </div>
            <span className="font-semibold text-base tracking-tight whitespace-nowrap">
              {brandName}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLang(lang === 'en' ? 'fa' : 'en')}
              className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors inline-flex items-center gap-1.5"
              aria-label={t('common.switchLanguage')}
            >
              <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{lang === 'en' ? 'فارسی' : 'EN'}</span>
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="h-8 w-8 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors inline-flex items-center justify-center"
              title={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
              aria-label={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <div className="w-full max-w-sm mx-auto my-10">
          {authLoading ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-7 w-48 bg-zinc-200 dark:bg-zinc-800 rounded" />
              <div className="h-4 w-72 bg-zinc-100 dark:bg-zinc-900 rounded" />
              <div className="h-11 w-full bg-zinc-100 dark:bg-zinc-900 rounded-lg mt-6" />
              <div className="h-11 w-full bg-zinc-100 dark:bg-zinc-900 rounded-lg" />
            </div>
          ) : (
            <>
              <div className="mb-8">
                <h1 className="text-2xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 text-balance">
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
                  <div className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-sm">
                    {error}
                  </div>
                )}

                <div className="space-y-1.5">
                  <label htmlFor="login-username" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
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
                      className={`w-full h-11 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg ps-10 pe-3.5 text-sm text-zinc-900 dark:text-zinc-50 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors ${
                        username ? 'font-mono' : ''
                      }`}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="login-password" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                    {t('auth.password')}
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
                    <input
                      id="login-password"
                      type="password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      autoComplete={isBootstrap ? 'new-password' : 'current-password'}
                      dir={password ? 'ltr' : 'auto'}
                      required
                      minLength={isBootstrap ? 6 : 4}
                      placeholder={t('auth.password.placeholder')}
                      className={`w-full h-11 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg ps-10 pe-3.5 text-sm text-zinc-900 dark:text-zinc-50 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors ${
                        password ? 'font-mono' : ''
                      }`}
                    />
                  </div>
                </div>

                {isBootstrap && (
                  <div className="space-y-1.5">
                    <label htmlFor="login-confirm-password" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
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
                        className={`w-full h-11 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg ps-10 pe-3.5 text-sm text-zinc-900 dark:text-zinc-50 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors ${
                          confirmPassword ? 'font-mono' : ''
                        }`}
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 mt-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-medium text-sm rounded-lg transition-colors inline-flex items-center justify-center gap-2"
                >
                  <span>{isBootstrap ? t('auth.setup.submit') : t('auth.login')}</span>
                  <ArrowRight className="w-4 h-4 rtl:rotate-180" />
                </button>
              </form>
            </>
          )}
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-500">
          {t('auth.footer')}
        </p>
      </div>

      {/* Architectural Visual Column */}
      <div className="hidden lg:flex lg:col-span-7 relative overflow-hidden bg-zinc-950 border-s border-zinc-200 dark:border-zinc-800">
        {!imgFailed ? (
          <img
            src={heroBackdrop}
            alt={
              lang === 'fa'
                ? 'معماری سرور و زیرساخت شبکه نکست‌شیلد SSH'
                : 'NextShield SSH precision server and optical fiber infrastructure'
            }
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-80"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-zinc-900 via-zinc-950 to-emerald-950/40" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/90 via-zinc-950/45 to-zinc-950/25" />

        <div className="relative z-10 mt-auto p-12 max-w-xl space-y-4">
          <h2 className="text-3xl font-semibold tracking-tight text-white text-balance leading-tight">
            {brandSub}
          </h2>
          <p className="text-sm text-zinc-300 leading-relaxed">
            {lang === 'fa'
              ? 'مدیریت یکپارچه دسترسی‌ها، پایش وضعیت شبکه و کنترل متمرکز حساب‌های کاربری در محیطی امن و سریع.'
              : 'Centralized access control, real-time network visibility, and streamlined account management.'}
          </p>
        </div>
      </div>
    </div>
  );
}
