// Pure sign-in helpers shared by the login page (server), the login form
// (browser) and tests. No network, cookies or browser storage here.

// Existing CleanQuote app pages. Labels and routes are checked against the app
// source: /ForgotPassword ("Forgot password?", "Send Reset Link"), Settings ->
// My Profile (BusinessSettings?tab=account_profile) -> "Sign-in & security" ->
// "Set password", and the "Account" page (AccountManagement) that team members
// without Settings access use.
export const appOrigin = 'https://app.thecleanquote.com';
export const forgotPasswordUrl = appOrigin + '/ForgotPassword';
export const profileSecurityUrl =
  appOrigin + '/BusinessSettings?tab=account_profile';
export const teamAccountUrl = appOrigin + '/AccountManagement';
export const appLoginUrl = appOrigin + '/Login';

// The exact 403 text app/auth/callback/route.ts returns when the sign-in state
// cookie is missing, invalid or already used. A test pins the two together.
export const restartError = 'Start sign-in again.';

export type LoginOutcome = {
  kind:
    | 'mismatch'
    | 'unconfirmed'
    | 'rate-limited'
    | 'code-rejected'
    | 'not-member'
    | 'two-step'
    | 'restart'
    | 'unavailable';
  message: string;
  // restart: send the browser through /auth/start for a fresh state cookie.
  action: 'retry' | 'restart';
};

const outcomes: { [K in LoginOutcome['kind']]: LoginOutcome } = {
  mismatch: {
    kind: 'mismatch',
    message:
      "That email and password don't match a CleanQuote account. If you sign in to CleanQuote with Google, you don't have a password yet: set one in CleanQuote first, or use Forgot password? to get an email that sets one.",
    action: 'retry',
  },
  unconfirmed: {
    kind: 'unconfirmed',
    message:
      "Your CleanQuote email isn't confirmed yet. Open the confirmation email from CleanQuote, then sign in here. You can resend it from the CleanQuote login page.",
    action: 'retry',
  },
  'rate-limited': {
    kind: 'rate-limited',
    message: 'Too many sign-in attempts. Wait a minute, then try again.',
    action: 'retry',
  },
  'code-rejected': {
    kind: 'code-rejected',
    message:
      "That code didn't work or has expired. Request a new code and try again.",
    action: 'retry',
  },
  'not-member': {
    kind: 'not-member',
    message:
      "You're signed in to CleanQuote, but this account is not linked to an active CleanQuote business. Ask your business owner to add you to their team in CleanQuote, then try again.",
    action: 'retry',
  },
  'two-step': {
    kind: 'two-step',
    message:
      "Your CleanQuote account uses two-step verification, which help center sign-in can't complete yet. You can still browse every guide.",
    action: 'retry',
  },
  restart: {
    kind: 'restart',
    message: 'This sign-in page expired. Refreshing it now...',
    action: 'restart',
  },
  unavailable: {
    kind: 'unavailable',
    message:
      'CleanQuote sign-in is temporarily unavailable. Try again in a few minutes.',
    action: 'retry',
  },
};

// GoTrue sends error_code (legacy body) or code (2024-01-01 body) plus a
// human message in msg, message or error_description.
function errorCode(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  if (typeof b.error_code === 'string') return b.error_code;
  if (typeof b.code === 'string') return b.code;
  return '';
}
function errorText(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  for (const key of ['msg', 'message', 'error_description', 'error'])
    if (typeof b[key] === 'string') return b[key] as string;
  return '';
}

// A failed response from CleanQuote Auth itself (password grant or code
// verification), before the help center sees any token.
export function authFailure(
  status: number,
  body: unknown,
  mode: 'password' | 'code' = 'password',
): LoginOutcome {
  if (status === 429 || errorCode(body).startsWith('over_'))
    return outcomes['rate-limited'];
  if (
    errorCode(body) === 'email_not_confirmed' ||
    /email not confirmed/i.test(errorText(body))
  )
    return outcomes.unconfirmed;
  if (status >= 400 && status < 500)
    return mode === 'code' ? outcomes['code-rejected'] : outcomes.mismatch;
  return outcomes.unavailable;
}

// A failed response from the help center's own /auth/callback. twoStep is
// true when the password grant showed a verified second factor, which the
// callback always refuses for a first-factor token.
export function callbackFailure(
  status: number,
  body: unknown,
  twoStep = false,
): LoginOutcome {
  const text = errorText(body);
  if (status === 409 || (status === 403 && text === restartError))
    return outcomes.restart;
  if (status === 403 && /membership/i.test(text))
    return twoStep ? outcomes['two-step'] : outcomes['not-member'];
  return outcomes.unavailable;
}

// The password grant response carries the user's factors. Only the help
// center's verdict counts; this only picks the clearer message.
export function hasVerifiedFactor(grant: unknown): boolean {
  const factors = (grant as { user?: { factors?: unknown } } | null)?.user
    ?.factors;
  return (
    Array.isArray(factors) &&
    factors.some((f) => (f as { status?: unknown })?.status === 'verified')
  );
}

const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Restarting keeps the typed address in the URL fragment. Browsers carry a
// fragment across the /auth/start redirect but never send it to a server, so
// the address stays out of request logs and out of browser storage.
export function restartLocation(destination: string, email: string): string {
  const fragment = new URLSearchParams({ restarted: '1' });
  const address = email.trim();
  if (address.length <= 254 && emailShape.test(address))
    fragment.set('email', address);
  return (
    '/auth/start?returnTo=' +
    encodeURIComponent(destination) +
    '#' +
    fragment.toString()
  );
}

export function readRestart(hash: string): {
  email: string;
  restarted: boolean;
} {
  const params = new URLSearchParams(hash.replace(/^#/, '').slice(0, 600));
  const email = (params.get('email') ?? '').trim();
  return {
    email: email.length <= 254 && emailShape.test(email) ? email : '',
    restarted: params.get('restarted') === '1',
  };
}

// Loop guard between /auth/start (which sets the state cookie and marks the
// redirect with started=<unix seconds>) and /auth/login. A recent marker with
// no cookie means the browser refused the cookie: show help instead of
// redirecting forever. An old or missing marker just starts again.
export const startedWindowSeconds = 120;
export function loginEntry(
  hasStateCookie: boolean,
  started: string | string[] | undefined,
  now: number,
): 'form' | 'start' | 'cookies-blocked' {
  if (hasStateCookie) return 'form';
  if (typeof started !== 'string' || !/^\d{1,12}$/.test(started))
    return 'start';
  const age = now - Number(started);
  return age >= -30 && age <= startedWindowSeconds ? 'cookies-blocked' : 'start';
}
