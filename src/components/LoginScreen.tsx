import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Lock,
  MessageCircle,
} from 'lucide-react';
import { useState } from 'react';
import { signInWithGoogle } from '../firebase';

const APP_LOGO_URL = '/assets/aistudio/4153f332a6d6433971df7ba6962e9a60_f4ca65db.jpg';
const FIREBASE_AUTH_SETTINGS_URL =
  'https://console.firebase.google.com/project/gen-lang-client-0913053453/authentication/settings';
const WHATSAPP_SUPPORT_URL = 'https://wa.me/252905149657?s=t';
const TIKTOK_PROFILE_URL = 'https://www.tiktok.com/@87.824';

interface LoginScreenProps {
  externalError?: string | null;
}

function mapAuthError(err: unknown): {
  message: string;
  isUnauthorizedDomain: boolean;
} {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const msg = err instanceof Error ? err.message : '';

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      message:
        'Daaqaddii Google waa la xiray ka hor intaadan galin. Fadlan mar kale isku day.',
      isUnauthorizedDomain: false,
    };
  }
  if (code === 'auth/popup-blocked') {
    return {
      message:
        'Browser-kaaga ayaa xannibay daaqadda (popup). Fadlan u oggolow popups kadibna mar kale taabo.',
      isUnauthorizedDomain: false,
    };
  }
  if (code === 'auth/unauthorized-domain') {
    const host =
      typeof window !== 'undefined' ? window.location.hostname : 'domain-kan';
    return {
      message: `Domain-kan (${host}) weli laguma darin Firebase Authorized Domains. Ku dar Firebase Console → Authentication → Settings → Authorized domains.`,
      isUnauthorizedDomain: true,
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      message: 'Internet-ka ayaan xiriir la samayn karin. Fadlan hubi shabakaddaada.',
      isUnauthorizedDomain: false,
    };
  }
  return {
    message:
      msg || 'Gelitaanka Google waa guuldareystay. Fadlan mar kale isku day.',
    isUnauthorizedDomain: false,
  };
}

export function LoginScreen({ externalError }: LoginScreenProps) {
  const [signingIn, setSigningIn] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unauthorizedDomain, setUnauthorizedDomain] = useState(false);
  const [copiedHost, setCopiedHost] = useState(false);

  const currentHost =
    typeof window !== 'undefined' ? window.location.hostname : '';

  const handleGoogleLogin = async () => {
    setSigningIn(true);
    setError(null);
    setUnauthorizedDomain(false);
    try {
      await signInWithGoogle();
    } catch (err) {
      const mapped = mapAuthError(err);
      setError(mapped.message);
      setUnauthorizedDomain(mapped.isUnauthorizedDomain);
    } finally {
      setSigningIn(false);
    }
  };

  const handleCopyDomain = async () => {
    if (!currentHost) return;
    try {
      await navigator.clipboard.writeText(currentHost);
      setCopiedHost(true);
      window.setTimeout(() => setCopiedHost(false), 2500);
    } catch {
      // Ignore clipboard rejection
    }
  };

  const displayError = error || externalError;
  const showDomainActions =
    unauthorizedDomain ||
    Boolean(displayError && displayError.includes('Authorized Domains'));

  return (
    <div className="min-h-screen bg-[#090A0F] text-[#F1F3F9] flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#11131D] p-7 sm:p-8 space-y-6 shadow-2xl">
        <div className="flex items-center gap-3">
          {!logoError ? (
            <img
              src={APP_LOGO_URL}
              alt="NOLAN VOICE"
              referrerPolicy="no-referrer"
              onError={() => setLogoError(true)}
              className="w-11 h-11 rounded-xl object-cover ring-1 ring-white/15 shrink-0"
            />
          ) : (
            <div className="w-11 h-11 rounded-xl bg-[#7C5CFF]/20 border border-[#7C5CFF]/40 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5 text-[#8B7BFF]" />
            </div>
          )}
          <div>
            <div className="text-lg font-bold tracking-tight text-white font-display">
              NOLAN VOICE
            </div>
            <div className="text-xs text-[#8D95B0]">
              Somali AI Subtitle &amp; Video Studio
            </div>
          </div>
        </div>

        <div className="space-y-2 border-t border-white/10 pt-5">
          <h1 className="text-xl font-semibold text-white">
            Soo gal Xisaabtaada Gaarka ah
          </h1>
          <p className="text-xs text-[#9BA3BE] leading-relaxed">
            Qof walba wuxuu leeyahay studio u gaar ah oo lagu kaydiyo muuqaallada, subtitles-ka, iyo eray-bixinta Soomaaliga ah.
          </p>
        </div>

        <div className="space-y-2.5 text-xs text-[#CBD2E6]">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#7C5CFF] shrink-0 mt-0.5" />
            <span>Muuqaalladaada iyo subtitles-kaaga adiga kaliya ayaa arki kara.</span>
          </div>
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#7C5CFF] shrink-0 mt-0.5" />
            <span>Mashruucyadaada, dejinta, iyo qaamuuskaaga waa kuwo kugu xiran.</span>
          </div>
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#7C5CFF] shrink-0 mt-0.5" />
            <span>Ka gal qalab kasta adigoo isticmaalaya akoonkaaga Google.</span>
          </div>
        </div>

        {displayError && (
          <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200 space-y-2.5">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{displayError}</span>
            </div>
            {showDomainActions && (
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {currentHost && (
                  <button
                    type="button"
                    onClick={handleCopyDomain}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-white/15 bg-[#090A0F] hover:bg-white/10 text-[11px] font-medium text-white whitespace-nowrap"
                  >
                    {copiedHost ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3 text-[#8B7BFF]" />
                    )}
                    {copiedHost ? 'Copied!' : `Copy ${currentHost}`}
                  </button>
                )}
                <a
                  href={FIREBASE_AUTH_SETTINGS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#7C5CFF] hover:bg-[#6A48F5] text-[11px] font-semibold text-white whitespace-nowrap"
                >
                  <ExternalLink className="w-3 h-3" />
                  Open Firebase Authorized Domains
                </a>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleLogin}
          disabled={signingIn}
          className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl bg-[#7C5CFF] hover:bg-[#6A48F5] text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
        >
          {signingIn ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Furaya Google Sign-In...
            </>
          ) : (
            <>
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
                />
              </svg>
              Ku gal Google (Continue with Google)
            </>
          )}
        </button>

        <div className="pt-3 border-t border-white/10 space-y-2.5">
          <div className="flex items-center justify-center gap-1.5 text-[11px] text-[#7D859E]">
            <Lock className="w-3 h-3 shrink-0" />
            <span>Xogtaada waxaa ilaaliya xaqiijinta akoonkaaga</span>
          </div>

          <div className="flex items-center justify-center gap-4 text-[11px] text-[#9BA3BE]">
            <a
              href={WHATSAPP_SUPPORT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-emerald-300 transition-colors"
            >
              <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
              WhatsApp Support
            </a>
            <span className="text-white/20" aria-hidden="true">
              ·
            </span>
            <a
              href={TIKTOK_PROFILE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-[#22D3EE] transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5 text-[#22D3EE]" />
              TikTok @87.824
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
